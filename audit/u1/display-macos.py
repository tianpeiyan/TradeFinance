"""Report the display mode of every online macOS display using CoreGraphics."""

import ctypes
import json

CG = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
CG.CGGetActiveDisplayList.argtypes = [ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_uint32)]
CG.CGDisplayCopyDisplayMode.argtypes = [ctypes.c_uint32]
CG.CGDisplayCopyDisplayMode.restype = ctypes.c_void_p
CG.CGDisplayModeGetRefreshRate.argtypes = [ctypes.c_void_p]
CG.CGDisplayModeGetRefreshRate.restype = ctypes.c_double
CG.CGDisplayModeGetWidth.argtypes = [ctypes.c_void_p]
CG.CGDisplayModeGetWidth.restype = ctypes.c_size_t
CG.CGDisplayModeGetHeight.argtypes = [ctypes.c_void_p]
CG.CGDisplayModeGetHeight.restype = ctypes.c_size_t
CG.CGDisplayModeRelease.argtypes = [ctypes.c_void_p]
CG.CGDisplayIsBuiltin.argtypes = [ctypes.c_uint32]
CG.CGDisplayIsAsleep.argtypes = [ctypes.c_uint32]

count = ctypes.c_uint32()
identifiers = (ctypes.c_uint32 * 16)()
status = CG.CGGetActiveDisplayList(16, identifiers, ctypes.byref(count))
displays = []
for display in identifiers[:count.value]:
    mode = CG.CGDisplayCopyDisplayMode(display)
    displays.append({
        'id': display, 'builtin': bool(CG.CGDisplayIsBuiltin(display)), 'asleep': bool(CG.CGDisplayIsAsleep(display)),
        'hz': CG.CGDisplayModeGetRefreshRate(mode) if mode else None,
        'width': CG.CGDisplayModeGetWidth(mode) if mode else None,
        'height': CG.CGDisplayModeGetHeight(mode) if mode else None,
    })
    if mode:
        CG.CGDisplayModeRelease(mode)
print(json.dumps({'status': status, 'activeDisplays': displays}))
