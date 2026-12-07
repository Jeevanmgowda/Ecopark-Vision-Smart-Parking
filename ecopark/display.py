"""Entry display output: console LED mock + optional MAX7219 LED matrix on a Raspberry Pi.

The web page /display renders the same message in the browser (big LED sign).
"""


def sign_message(free, total, slot_id=None, direction=None):
    if total == 0:
        return {"line1": "CALIBRATING", "line2": "", "status": "wait"}
    if free == 0:
        return {"line1": "LOT FULL", "line2": "PLEASE DO NOT ENTER", "status": "full"}
    l2 = f"GO {direction} -> BAY {slot_id}" if slot_id else ""
    return {"line1": f"{free} FREE / {total}", "line2": l2, "status": "low" if free / total < 0.15 else "ok"}


class EntryDisplay:
    def __init__(self, use_hardware=False):
        self.last = None
        self.device = None
        if use_hardware:  # pragma: no cover
            try:
                from luma.core.interface.serial import noop, spi
                from luma.led_matrix.device import max7219
                self.device = max7219(spi(port=0, device=0, gpio=noop()), cascaded=4, block_orientation=-90)
            except Exception as e:
                print("[display] MAX7219 not available:", e)

    def show(self, msg):
        text = f"{msg['line1']}  {msg['line2']}".strip()
        if text == self.last:
            return
        self.last = text
        print(f"[ENTRY SIGN] {text}")
        if self.device is not None:  # pragma: no cover
            from luma.core.legacy import show_message
            from luma.core.legacy.font import CP437_FONT, proportional
            show_message(self.device, text, fill="white", font=proportional(CP437_FONT), scroll_delay=0.03)
