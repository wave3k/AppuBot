#!/usr/bin/env python3
"""
A window for the computer-use benchmark to work in (Linux, GTK 3).

  linux_target.py target|user X Y WIDTH HEIGHT

"target" is the window the bot works in: a magenta band, a "Press" button with a count of its presses beside it (a
window that reacts to a click changes, as real ones do), a text field named "Field" (it reports when it gets the
window's keyboard focus) and a scrolling column of "Row N" buttons, which report their clicks. "user" stands for the
person's own window: it reports when it loses the keyboard focus, when the real pointer moves and any click or key that
lands in it by mistake.

Everything that happens is written to stdout, one JSON object per line: {"t": <epoch ms>, "ev": "...", ...}.
Lines on stdin are commands: "reset" (empty the field, scroll to the top), "front" (come to the front),
"park X Y" (put the real pointer there).
"""
import json
import sys
import time

import gi

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk, GLib, Gtk  # noqa: E402

role = sys.argv[1]
x, y, width, height = (int(v) for v in sys.argv[2:6])


def log(ev, **more):
    sys.stdout.write(json.dumps({'t': time.time() * 1000, 'ev': ev, **more}) + '\n')
    sys.stdout.flush()


win = Gtk.Window(title='Bench Target' if role == 'target' else 'Bench User')
win.set_default_size(width, height)
win.move(x, y)
win.connect('destroy', Gtk.main_quit)
win.connect('focus-in-event', lambda *_: log('focus', on=True))
win.connect('focus-out-event', lambda *_: log('focus', on=False))

css = Gtk.CssProvider()
css.load_from_data(b'#band { background: #ff00ff; } #user { background: #00c040; }')
Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
win.add(box)
band = Gtk.Box()
band.set_name('band' if role == 'target' else 'user')
band.set_size_request(-1, 28)
box.pack_start(band, False, False, 0)

field = Gtk.Entry()
field.get_accessible().set_name('Field')
scroller = Gtk.ScrolledWindow()

if role == 'target':
    clicks = [0]

    count = Gtk.Label(label='Pressed 0')

    def pressed(_button):
        clicks[0] += 1
        count.set_text(f'Pressed {clicks[0]}')
        log('click', n=clicks[0])

    button = Gtk.Button(label='Press')
    button.connect('clicked', pressed)
    press_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
    press_row.pack_start(button, True, True, 0)
    press_row.pack_start(count, False, False, 8)
    box.pack_start(press_row, False, False, 0)
    field.connect('changed', lambda e: log('text', value=e.get_text()))
    field.connect('activate', lambda _e: log('enter'))
    box.pack_start(field, False, False, 0)
    rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
    for i in range(200):
        row = Gtk.Button(label=f'Row {i}')
        # the row that was pressed shows: a bot can tell that its press did something
        row.connect('clicked', lambda _b, n=i: (count.set_text(f'Pressed {clicks[0]}, last row pressed: Row {n}'), log('row', n=n)))
        rows.pack_start(row, False, False, 0)
    scroller.add(rows)
    # with how much of the list shows and how long it is: where a row is can be worked out from them
    scroller.get_vadjustment().connect('value-changed', lambda a: log('scroll', pos=round(a.get_value()), view=round(a.get_page_size()), total=round(a.get_upper())))
    box.pack_start(scroller, True, True, 0)
    win.connect('key-press-event', lambda _w, e: log('key', key=Gdk.keyval_name(e.keyval)))
    focused = [False]

    def watch_field():
        now = win.get_focus() is field
        if now != focused[0]:
            focused[0] = now
            log('field', on=now)
        return True

    GLib.timeout_add(8, watch_field)
else:
    # the person's window: nothing the bot sends may land here
    box.pack_start(field, False, False, 0)
    win.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
    win.connect('button-press-event', lambda *_: log('stray', what='click'))
    win.connect('key-press-event', lambda _w, e: log('stray', what='key', key=Gdk.keyval_name(e.keyval)))
    field.connect('changed', lambda e: e.get_text() and log('stray', what='text', value=e.get_text()))
    pointer = Gdk.Display.get_default().get_default_seat().get_pointer()
    last = [None]

    def sample():
        _screen, px, py = pointer.get_position()
        if last[0] != (px, py):
            last[0] = (px, py)
            log('cursor', x=px, y=py)
        return True

    GLib.timeout_add(4, sample)


def command(source, _condition):
    line = source.readline()
    if not line:
        Gtk.main_quit()
        return False
    words = line.split()
    if not words:
        return True
    if words[0] == 'reset':
        field.set_text('')
        win.set_focus(None)
        if role == 'target':
            scroller.get_vadjustment().set_value(0)
        log('reset')
    elif words[0] == 'front':
        win.present_with_time(Gdk.CURRENT_TIME)
    elif words[0] == 'park' and role == 'user':
        pointer.warp(Gdk.Screen.get_default(), int(words[1]), int(words[2]))
        last[0] = (int(words[1]), int(words[2]))
    return True


GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, command)
win.show_all()
log('ready')
Gtk.main()
