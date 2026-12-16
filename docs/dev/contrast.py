# Проверка контраста пар токенов V2 (WCAG): python3 docs/dev/contrast.py
def L(h):
    c = [int(h[i:i+2], 16) / 255 for i in (1, 3, 5)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
def cr(a, b):
    a, b = L(a), L(b); return (max(a, b) + .05) / (min(a, b) + .05)
PAIRS = [('primary/white', '#3451c7', '#ffffff', 4.5), ('primary-strong/soft', '#22378f', '#edf1fe', 4.5), ('text-3/white', '#5d6879', '#ffffff', 4.5),
         ('text-3/bg', '#5d6879', '#f4f6f9', 4.5), ('text-3/surface-3', '#5d6879', '#eef1f6', 4.5), ('placeholder/white', '#6b7686', '#ffffff', 4.5),
         ('ok', '#1d6a43', '#e6f5ec', 4.5), ('warn', '#8a4600', '#fff5e5', 4.5), ('bad', '#a3283f', '#fdf0f2', 4.5), ('info', '#1b4f96', '#e8f0fd', 4.5),
         ('focus/bg (не текст)', '#2563eb', '#f4f6f9', 3.0)]
bad = 0
for name, a, b, need in PAIRS:
    r = cr(a, b); bad += r < need; print(f'{name:24} {r:5.2f} {"OK" if r >= need else "МАЛО"}')
raise SystemExit(bad)
