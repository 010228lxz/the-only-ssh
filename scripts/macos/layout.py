# dmgbuild settings. Run from the checkout root with -D app=/path/to/The Only SSH.app
import os
app = os.path.abspath(defines["app"])
files = [app]
symlinks = {"Applications": "/Applications"}
icon = os.path.join(app, "Contents/Resources/icon.icns")
background = os.path.abspath("scripts/macos/background.png")
window_rect = ((160, 140), (700, 408))
icon_locations = {"The Only SSH.app": (176, 216), "Applications": (524, 216)}
icon_size = 104
text_size = 13
default_view = "icon-view"
