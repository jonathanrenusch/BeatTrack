"""Ideal conducting movement: frictionless ball in the parabolic bowl y = k x^2.

Dimensionless: u = x/A, eps = 2kA (wall slope at the turning point), time in units of 1/sqrt(2 g k).
EOM: (1 + eps^2 u^2) u'' + eps^2 u u'^2 + u = 0.   Speed along the path: v/vmax = sqrt(1 - u^2).
Draws ideal_movement.png next to this file.
"""
from pathlib import Path
import numpy as np
import matplotlib.pyplot as plt


def simulate(eps, dt=1e-4, T=20.0):
    def f(s):
        u, w = s
        return np.array([w, -(eps**2 * u * w**2 + u) / (1 + eps**2 * u**2)])
    s = np.array([0.0, 1.0])  # start at the bottom; energy 1 -> amplitude 1
    n = int(T / dt)
    out = np.empty((n, 2))
    for i in range(n):
        out[i] = s
        k1 = f(s); k2 = f(s + dt / 2 * k1); k3 = f(s + dt / 2 * k2); k4 = f(s + dt * k3)
        s = s + dt / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
    t = np.arange(n) * dt
    u, w = out[:, 0], out[:, 1]
    speed = np.abs(w) * np.sqrt(1 + eps**2 * u**2)
    zc = np.where(((u[:-1] < 0) & (u[1:] >= 0)) | ((u[:-1] > 0) & (u[1:] <= 0)))[0]
    half = np.mean(np.diff(t[zc]))  # one beat = time between bottom passages
    return dict(t=t, u=u, sp=speed, half=half)


def main():
    res = {eps: simulate(eps) for eps in (0.0, 1.0, 2.0)}
    styles = {0.0: ('#1f4e79', '-', 'small swing (ε → 0)'), 1.0: ('#2e86c1', '--', 'ε = 1'), 2.0: ('#85c1e9', ':', 'ε = 2')}
    fig, axs = plt.subplots(1, 3, figsize=(7.1, 2.6), gridspec_kw=dict(width_ratios=[1.1, 1.3, 1.1]))
    ax = axs[0]; eps = 1.0; r = res[eps]
    xx = np.linspace(-1.15, 1.15, 200); ax.plot(xx, eps / 2 * xx**2, color='#6B6B6B', lw=1)
    tb = r['t'] / r['half']; sel = (tb >= 0) & (tb <= 2.0)
    ts = np.arange(0, 2.0001, 1 / 12); us = np.interp(ts, tb[sel], r['u'][sel])
    ax.scatter(us, eps / 2 * us**2 + 0.06, s=14, color='#1f4e79', zorder=3)
    ax.set_xlabel('horizontal position x / A'); ax.set_ylabel('height y / A'); ax.set_title('Ball every 1/12 beat (ε = 1)')
    ax = axs[1]
    for eps, (c, ls, lab) in styles.items():
        r = res[eps]; tb = r['t'] / r['half']; m = tb <= 3.02
        ax.plot(tb[m], r['sp'][m], color=c, ls=ls, lw=1.4)
    for b in range(4):
        ax.axvline(b, color='#c0392b', lw=0.6, alpha=0.6)
    ax.set_xlabel('time (metronome beats)'); ax.set_ylabel('speed / peak speed'); ax.set_title('Speed peaks on each click')
    ax = axs[2]
    for eps, (c, ls, lab) in styles.items():
        r = res[eps]; m = r['t'] <= 2 * r['half']
        ax.plot(r['u'][m], r['sp'][m], color=c, ls=ls, lw=1.4, label=lab)
    ax.set_xlabel('horizontal position x / A'); ax.set_ylabel('speed / peak speed'); ax.set_title('Same curve for every bowl')
    ax.set_ylim(-0.03, 1.55); ax.legend(loc='upper center', fontsize=7, frameon=False)
    fig.tight_layout()
    fig.savefig(Path(__file__).with_name('ideal_movement.png'), dpi=300)


if __name__ == '__main__':
    main()
