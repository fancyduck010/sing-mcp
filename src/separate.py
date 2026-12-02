#!/usr/bin/env python3
"""Bounded CPU MDX inference. Model parameters follow upstream UVR model_data.json.

KARA predicts instrumental + backing vocals: subtract it to retain the lead.
No torch/audio-separator dependency; float32 FFT and batched overlap-add.
"""
import sys
from pathlib import Path

import numpy as np
from scipy import fft
from scipy.io import wavfile

RATE = 44100
HOP = 1024
PROFILES = {
    'Kim_Vocal_2.onnx': (7680, 3072, 1.009, False),
    'UVR_MDXNET_KARA_2.onnx': (5120, 2048, 1.065, True),
}


class Transform:
    def __init__(self, n_fft, dim_f, dim_t):
        self.n_fft, self.dim_f, self.dim_t = n_fft, dim_f, dim_t
        self.trim = n_fft // 2
        self.chunk = HOP * (dim_t - 1)
        self.step = self.chunk - 2 * self.trim
        self.window = np.hanning(n_fft + 1)[:-1].astype(np.float32)
        self.blocks = (n_fft + HOP - 1) // HOP
        scale = np.zeros((dim_t + self.blocks, HOP), np.float32)
        win2 = np.pad(self.window**2, (0, self.blocks * HOP - n_fft)).reshape(self.blocks, HOP)
        for i in range(self.blocks):
            scale[i:i + dim_t] += win2[i]
        self.scale = np.maximum(scale.reshape(-1), 1e-8)

    def stft(self, waves):
        padded = np.pad(waves, ((0, 0), (self.trim, self.trim)), mode='reflect')
        frames = np.lib.stride_tricks.sliding_window_view(padded, self.n_fft, axis=-1)[:, ::HOP, :][:, :self.dim_t]
        spec = fft.rfft(frames * self.window, axis=-1).transpose(0, 2, 1)[:, :self.dim_f]
        packed = np.stack((spec.real, spec.imag), axis=1).reshape(1, 4, self.dim_f, self.dim_t)
        packed[:, :, :3] = 0  # Upstream MDX preprocessing: suppress DC/lowest bins.
        return packed

    def istft(self, packed):
        channels = packed.reshape(2, 2, self.dim_f, self.dim_t)
        spec = np.zeros((2, self.n_fft // 2 + 1, self.dim_t), np.complex64)
        spec[:, :self.dim_f] = channels[:, 0] + 1j * channels[:, 1]
        frames = fft.irfft(spec.transpose(0, 2, 1), n=self.n_fft, axis=-1) * self.window
        frames = np.pad(frames, ((0, 0), (0, 0), (0, self.blocks * HOP - self.n_fft)))
        output = np.zeros((2, self.dim_t + self.blocks, HOP), np.float32)
        for i in range(self.blocks):
            output[:, i:i + self.dim_t] += frames[:, :, i * HOP:(i + 1) * HOP]
        output = output.reshape(2, -1) / self.scale
        return output[:, self.trim:self.trim + self.chunk]


def infer(source, destination, model):
    import onnxruntime as ort
    if model.name not in PROFILES:
        raise ValueError(f'unknown model profile: {model.name}')
    n_fft, dim_f, gain, subtract = PROFILES[model.name]
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    session = ort.InferenceSession(str(model), sess_options=options, providers=['CPUExecutionProvider'])
    inp = session.get_inputs()[0]
    transform = Transform(n_fft, dim_f, inp.shape[-1])
    rate, audio = wavfile.read(source, mmap=True)
    if rate != RATE or audio.dtype not in (np.int16, np.float32):
        raise ValueError('input must be 44.1 kHz int16/float32 PCM WAV')
    samples = len(audio)
    raw = Path(destination).with_suffix('.f32')
    vocals = np.memmap(raw, dtype=np.float32, mode='w+', shape=(samples, 2))
    try:
        for start in range(0, samples, transform.step):
            mix = np.zeros((2, transform.chunk), np.float32)
            left = max(0, start - transform.trim)
            right = min(samples, start + transform.step + transform.trim)
            values = audio[left:right].astype(np.float32)
            if audio.dtype == np.int16:
                values /= 32768.0
            if values.ndim == 1:
                values = np.column_stack((values, values))
            offset = left - (start - transform.trim)
            mix[:, offset:offset + len(values)] = values[:, :2].T
            packed = transform.stft(mix)
            prediction = session.run(None, {inp.name: packed})[0]
            primary = transform.istft(prediction) * gain
            if subtract:
                # Match the model bandwidth before subtraction (UVR match_mix).
                primary = transform.istft(packed) - primary
            count = min(transform.step, samples - start)
            vocals[start:start + count] = primary[:, transform.trim:transform.trim + count].T
        vocals.flush()
        wavfile.write(destination, RATE, np.asarray(vocals))
    finally:
        del vocals
        raw.unlink(missing_ok=True)


def main(source, destination, models):
    directory = Path(models)
    intermediate = Path(destination).with_suffix('.vocal.wav')
    try:
        infer(source, intermediate, directory / 'Kim_Vocal_2.onnx')
        infer(intermediate, destination, directory / 'UVR_MDXNET_KARA_2.onnx')
    finally:
        intermediate.unlink(missing_ok=True)


if __name__ == '__main__':
    main(*sys.argv[1:])
