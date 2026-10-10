"""
Generate a 128x128 PNG icon for the DeepSeek Plan/Build Mode extension.
The icon shows a split circle: blue (Plan) on the left, green (Build) on the right.
"""

from PIL import Image, ImageDraw

# Output file name (must match manifest.json)
OUTPUT = "icon128.png"

# Icon size in pixels
SIZE = 128

# Colors
BG_COLOR = (15, 17, 20, 255)          # dark background (matches DeepSeek UI)
PLAN_COLOR = (59, 130, 246, 255)      # blue
BUILD_COLOR = (16, 185, 129, 255)     # green
WHITE = (255, 255, 255, 255)


def make_icon(path: str = OUTPUT, size: int = SIZE) -> None:
    """Create the icon and save it as a PNG file."""

    # Use 4x supersampling for smooth edges, then downscale.
    scale = 4
    s = size * scale

    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded-square background (like a modern app icon).
    margin = int(s * 0.06)
    radius = int(s * 0.22)
    draw.rounded_rectangle(
        [margin, margin, s - margin, s - margin],
        radius=radius,
        fill=BG_COLOR,
    )

    # Split circle: left half blue (Plan), right half green (Build).
    cx, cy = s // 2, s // 2
    r = int(s * 0.30)

    # Left half (Plan) - arc from 90 to 270 degrees.
    draw.pieslice(
        [cx - r, cy - r, cx + r, cy + r],
        start=90,
        end=270,
        fill=PLAN_COLOR,
    )
    # Right half (Build) - arc from 270 to 90 degrees.
    draw.pieslice(
        [cx - r, cy - r, cx + r, cy + r],
        start=270,
        end=90,
        fill=BUILD_COLOR,
    )

    # Thin white vertical divider between the two halves.
    line_w = max(1, int(s * 0.012))
    draw.line(
        [(cx, cy - r), (cx, cy + r)],
        fill=WHITE,
        width=line_w,
    )

    # Outer ring for a cleaner look.
    ring_w = max(1, int(s * 0.012))
    draw.ellipse(
        [cx - r, cy - r, cx + r, cy + r],
        outline=WHITE,
        width=ring_w,
    )

    # Downscale to final size with high-quality resampling.
    img = img.resize((size, size), Image.LANCZOS)
    img.save(path, format="PNG")
    print(f"✅ Saved: {path} ({size}x{size})")


if __name__ == "__main__":
    make_icon()