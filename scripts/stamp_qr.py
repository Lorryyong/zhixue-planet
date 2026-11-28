#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
给微信预览二维码叠加标题水印：智学星球 + 版本号。
用法: python3 scripts/stamp_qr.py <二维码路径> <版本号>
原地覆盖；在二维码下方扩展白色区域放文字，不遮挡码区，保证可扫码。
"""
import sys
from PIL import Image, ImageDraw, ImageFont

QR_PATH = sys.argv[1]
VERSION = sys.argv[2] if len(sys.argv) > 2 else ''

FONT_PATH = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
FONT_REG = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'

img = Image.open(QR_PATH).convert('RGB')
w, h = img.size

# 顶部标题区 + 底部版本区
title_h = 96
footer_h = 70
pad = 24
canvas_w = w + pad * 2
canvas_h = h + title_h + footer_h + pad
canvas = Image.new('RGB', (canvas_w, canvas_h), 'white')
canvas.paste(img, (pad, title_h))

draw = ImageDraw.Draw(canvas)

def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()

f_title = font(FONT_PATH, 54)
f_sub = font(FONT_REG, 30)

# 居中标题
title = '智学星球'
tb = draw.textbbox((0, 0), title, font=f_title)
tw = tb[2] - tb[0]
draw.text(((canvas_w - tw) / 2, 18), title, fill='#2b2b8f', font=f_title)

# 副标题：预览码 + 版本号
sub = ('预览码 ' + ('v' + VERSION if VERSION else '')).strip()
sb = draw.textbbox((0, 0), sub, font=f_sub)
sw = sb[2] - sb[0]
draw.text(((canvas_w - sw) / 2, title_h + h + 14), sub, fill='#666666', font=f_sub)

canvas.save(QR_PATH, 'PNG')
print(f'水印已叠加: {QR_PATH} ({canvas_w}x{canvas_h})')
