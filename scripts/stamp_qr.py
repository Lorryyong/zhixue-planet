#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
给微信预览二维码叠加品牌水印：新规范 Logo + 拾星手账 + 版本号。
用法: python3 scripts/stamp_qr.py <二维码路径> <版本号>
原地覆盖；在二维码下方扩展白色区域放文字，不遮挡码区，保证可扫码。
"""
import os
import sys
from PIL import Image, ImageDraw, ImageFont

QR_PATH = sys.argv[1]
VERSION = sys.argv[2] if len(sys.argv) > 2 else ''

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOGO_PATH = os.path.join(ROOT, 'miniprogram', 'images', 'brand', 'logo-watermark.png')

FONT_PATH = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
FONT_REG = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
INK = '#1E293B'  # 规范：深海靛蓝墨（标题色）

img = Image.open(QR_PATH).convert('RGB')
w, h = img.size

# 顶部标题区 + 底部版本区
title_h = 108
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

# 顶部：Logo（左）+ 拾星手账（右），整体水平居中、垂直居中于标题区
title = '拾星手账'
tb = draw.textbbox((0, 0), title, font=f_title)
tw = tb[2] - tb[0]
th = tb[3] - tb[1]

logo_size = 76
gap = 16
has_logo = os.path.exists(LOGO_PATH)
group_w = (logo_size + gap if has_logo else 0) + tw
start_x = (canvas_w - group_w) / 2

# 文字垂直居中
text_y = title_h / 2 - (tb[1] + tb[3]) / 2
if has_logo:
    logo = Image.open(LOGO_PATH).convert('RGBA').resize((logo_size, logo_size), Image.LANCZOS)
    logo_y = int((title_h - logo_size) / 2)
    canvas.paste(logo, (int(start_x), logo_y), logo)  # 用 alpha 作 mask，圆角外透明
    draw.text((start_x + logo_size + gap, text_y), title, fill=INK, font=f_title)
else:
    draw.text((start_x, text_y), title, fill=INK, font=f_title)

# 副标题：预览码 + 版本号
sub = ('预览码 ' + ('v' + VERSION if VERSION else '')).strip()
sb = draw.textbbox((0, 0), sub, font=f_sub)
sw = sb[2] - sb[0]
draw.text(((canvas_w - sw) / 2, title_h + h + 14), sub, fill='#666666', font=f_sub)

canvas.save(QR_PATH, 'PNG')
print(f'水印已叠加: {QR_PATH} ({canvas_w}x{canvas_h})')
