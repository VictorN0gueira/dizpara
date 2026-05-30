"""
DizPara — Signal Meridian Logo Generator
Generates: logo mark PNG + showcase PNG at print quality
"""
from PIL import Image, ImageDraw, ImageFont
import numpy as np
import math, os

# ── Colors ──────────────────────────────────────────────────────────────────
NAVY  = (10,  10,  147, 255)
BLUE  = (0,  139,  254, 255)
CYAN  = (9,  192,  224, 255)
LIME  = (188, 227,  79, 255)
WHITE = (255, 255, 255, 255)
DARK  = (10,  10,  20,  255)

# ── Helper: vertical gradient on numpy array ─────────────────────────────────
def vertical_gradient(h, c_top, c_bot):
    arr = np.zeros((h, 1, 4), dtype=np.uint8)
    for i in range(h):
        t = i / max(h - 1, 1)
        arr[i, 0] = [
            int(c_top[j] + (c_bot[j] - c_top[j]) * t) for j in range(4)
        ]
    return arr

# ── Draw the Pin Mensagem mark onto a transparent canvas ─────────────────────
def draw_mark(size: int) -> Image.Image:
    """
    Renders the refined DizPara mark at `size`×`size` px.
    No background. Gradient fill on the shape, white knockout dots.
    """
    S = size
    scale = S / 64.0

    # Build gradient image (full height)
    grad_arr = vertical_gradient(S, NAVY, CYAN)
    grad_arr = np.tile(grad_arr, (1, S, 1))
    gradient_img = Image.fromarray(grad_arr, 'RGBA')

    # Build alpha mask: the pin+bubble silhouette at high res
    mask = Image.new('L', (S, S), 0)
    md = ImageDraw.Draw(mask)

    # Center of the circle (refined proportions)
    cx = 32 * scale
    cy = 24 * scale   # moved up slightly for more elegant pin length
    r  = 18 * scale   # slightly smaller radius for lighter feel

    # Pin tip — extended for a cleaner, more architectural feel
    tip_y = 58 * scale

    # Draw filled circle
    md.ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)

    # Draw the pin triangle (from two tangent points to tip)
    half_base = math.sqrt(max(r**2 - (tip_y - cy)**2 * 0, 0))
    # Use fixed half-base for the pin opening
    half_base = 6 * scale
    pin_poly = [
        (cx - half_base, cy + r * 0.7),
        (cx + half_base, cy + r * 0.7),
        (cx, tip_y),
    ]
    md.polygon(pin_poly, fill=255)

    # Knock out the 3 dots (subtract from mask = white holes)
    dot_y  = 23.5 * scale
    dot_r  = 2.9  * scale   # slightly larger for legibility
    dot_xs = [22.5 * scale, 32 * scale, 41.5 * scale]  # symmetric spacing
    for dx in dot_xs:
        md.ellipse([dx - dot_r, dot_y - dot_r, dx + dot_r, dot_y + dot_r], fill=0)

    # Composite: gradient image masked by pin shape
    mark = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    mark.paste(gradient_img, mask=mask)
    return mark


# ── Showcase canvas ───────────────────────────────────────────────────────────
def create_showcase():
    W, H = 1600, 1000
    canvas = Image.new('RGB', (W, H), (248, 248, 252))  # near-white

    # -- Background panels ---------------------------------------------------
    d = ImageDraw.Draw(canvas)

    # Left panel: dark
    d.rectangle([0, 0, W // 2, H], fill=(12, 12, 24))

    # Subtle grid on dark panel
    for x in range(0, W // 2, 40):
        d.line([(x, 0), (x, H)], fill=(255, 255, 255, 15), width=1)
    for y in range(0, H, 40):
        d.line([(0, y), (W // 2, y)], fill=(255, 255, 255, 15), width=1)

    # -- Large mark (center of each panel) -----------------------------------
    mark_lg = draw_mark(280)

    # Dark panel — mark centered
    canvas.paste(mark_lg, (W // 4 - 140, H // 2 - 180), mark_lg)

    # Light panel — mark centered (on light, show natural)
    canvas.paste(mark_lg, (W * 3 // 4 - 140, H // 2 - 180), mark_lg)

    # -- Small / medium sizes (bottom row) -----------------------------------
    sizes_dark  = [48, 72, 96, 128]
    sizes_light = [48, 72, 96, 128]
    x_off_d = 80
    x_off_l = W // 2 + 80
    y_row = H - 160

    for sz in sizes_dark:
        m = draw_mark(sz)
        canvas.paste(m, (x_off_d, y_row - sz // 2), m)
        x_off_d += sz + 40

    for sz in sizes_light:
        m = draw_mark(sz)
        canvas.paste(m, (x_off_l, y_row - sz // 2), m)
        x_off_l += sz + 40

    # -- Wordmark: icon + text -----------------------------------------------
    # Place wordmark below large mark on both panels
    # (using PIL's default font as fallback — renders the name)
    try:
        # Try loading a clean font if available
        fnt_lg = ImageFont.truetype("arial.ttf", 52)
        fnt_sm = ImageFont.truetype("arial.ttf", 18)
    except:
        fnt_lg = ImageFont.load_default()
        fnt_sm = ImageFont.load_default()

    d2 = ImageDraw.Draw(canvas)

    # Dark panel wordmark
    wx_d = W // 4 - 60
    wy_d = H // 2 + 125
    d2.text((wx_d, wy_d), "DizPara", font=fnt_lg, fill=(255, 255, 255))

    # Light panel wordmark
    wx_l = W * 3 // 4 - 60
    d2.text((wx_l, wy_d), "DizPara", font=fnt_lg, fill=(10, 10, 147))

    # -- Labels ---------------------------------------------------------------
    d2.text((W // 4 - 80, H - 40), "Dark · Navy Gradient", font=fnt_sm, fill=(120, 130, 160))
    d2.text((W * 3 // 4 - 80, H - 40), "Light · Navy Gradient", font=fnt_sm, fill=(80, 90, 120))

    # -- Thin divider line ---------------------------------------------------
    d2.line([(W // 2, 60), (W // 2, H - 60)], fill=(80, 80, 100), width=1)

    return canvas


# ── Standalone mark (transparent PNG) ────────────────────────────────────────
def create_standalone():
    """512×512 transparent PNG — the actual logo file"""
    return draw_mark(512)


# ── Favicon-size mark ─────────────────────────────────────────────────────────
def create_favicon():
    return draw_mark(64)


# ── Run ───────────────────────────────────────────────────────────────────────
os.makedirs("branding/output", exist_ok=True)

print("Generating showcase...")
showcase = create_showcase()
showcase.save("branding/output/dizpara-logo-showcase.png", "PNG", dpi=(300, 300))
print("  → branding/output/dizpara-logo-showcase.png")

print("Generating standalone mark (512px transparent)...")
mark = create_standalone()
mark.save("branding/output/dizpara-mark-512.png", "PNG")
print("  → branding/output/dizpara-mark-512.png")

print("Generating favicon (64px)...")
fav = create_favicon()
fav.save("branding/output/dizpara-mark-64.png", "PNG")
print("  → branding/output/dizpara-mark-64.png")

print("\nDone! ✓")
