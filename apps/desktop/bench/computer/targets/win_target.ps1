# A window for the computer-use benchmark to work in (Windows, Windows Forms). Same arguments, reports and commands
# as linux_target.py:
#
#   powershell -File win_target.ps1 target|user X Y WIDTH HEIGHT
param([string]$Role = 'target', [int]$X = 60, [int]$Y = 90, [int]$W = 620, [int]$H = 460)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class BenchNative {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  static readonly object gate = new object();
  public const byte OwnKey = 0xE8;

  // Windows lets only the process in front pass the foreground on (a plain Activate from behind just flashes the
  // taskbar): sharing the front window's input queue for a moment counts as being it
  public static bool TakeFront(IntPtr window) {
    IntPtr front = GetForegroundWindow();
    if (front != window) {
      uint pid = 0;
      uint theirs = front == IntPtr.Zero ? 0 : GetWindowThreadProcessId(front, out pid);
      uint mine = GetCurrentThreadId();
      bool joined = theirs != 0 && theirs != mine && AttachThreadInput(mine, theirs, true);
      BringWindowToTop(window);
      SetForegroundWindow(window);
      if (joined) AttachThreadInput(mine, theirs, false);
    }
    if (GetForegroundWindow() != window) return false;
    // a person at the keyboard: the last real input is theirs, and Windows lets no other app take the foreground from
    // them. A press of a key that is assigned to nothing is such input, and does nothing (its release alone does
    // not count).
    keybd_event(OwnKey, 0, 0, UIntPtr.Zero);
    keybd_event(OwnKey, 0, 2, UIntPtr.Zero);
    return true;
  }

  public static double Now() { return (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
  public static void Say(string json) { lock (gate) { Console.Out.WriteLine(json); Console.Out.Flush(); } }

  // the real pointer, read every millisecond: a move there and back within one timer tick still shows
  public static void WatchPointer() {
    timeBeginPeriod(1);
    var thread = new Thread(() => {
      POINT last = new POINT { X = int.MinValue, Y = int.MinValue };
      while (true) {
        POINT p;
        if (GetCursorPos(out p) && (p.X != last.X || p.Y != last.Y)) {
          last = p;
          Say("{\"t\":" + Now().ToString("F1", CultureInfo.InvariantCulture) + ",\"ev\":\"cursor\",\"x\":" + p.X + ",\"y\":" + p.Y + "}");
        }
        Thread.Sleep(1);
      }
    });
    thread.IsBackground = true;
    thread.Start();
  }

  public static void ReadCommands(Form form, Action<string> run) {
    var thread = new Thread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        var words = line;
        try { form.BeginInvoke(run, words); } catch { }
      }
      Environment.Exit(0);
    });
    thread.IsBackground = true;
    thread.Start();
  }
}
'@

[System.Windows.Forms.Application]::EnableVisualStyles()

function Say([string]$Event, [hashtable]$More = @{}) {
  $More['t'] = [BenchNative]::Now()
  $More['ev'] = $Event
  [BenchNative]::Say(($More | ConvertTo-Json -Compress))
}

$form = New-Object System.Windows.Forms.Form
$form.Text = if ($Role -eq 'target') { 'Bench Target' } else { 'Bench User' }
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point($X, $Y)
$form.Size = New-Object System.Drawing.Size($W, $H)
$form.KeyPreview = $true
$form.Add_Activated({ Say 'focus' @{ on = $true } })
$form.Add_Deactivate({ Say 'focus' @{ on = $false } })

$band = New-Object System.Windows.Forms.Panel
$band.Location = New-Object System.Drawing.Point(0, 0)
$band.Size = New-Object System.Drawing.Size(4000, 28)
$band.BackColor = if ($Role -eq 'target') { [System.Drawing.Color]::FromArgb(255, 0, 255) } else { [System.Drawing.Color]::FromArgb(0, 192, 64) }
$form.Controls.Add($band)

$field = New-Object System.Windows.Forms.TextBox
$field.AccessibleName = 'Field'
$field.Location = New-Object System.Drawing.Point(16, $(if ($Role -eq 'target') { 78 } else { 40 }))
$field.Width = 300
$rows = $null
$script:clicks = 0
$script:lastScroll = 0
$script:fieldFocused = $false

if ($Role -eq 'target') {
  $press = New-Object System.Windows.Forms.Button
  $press.Text = 'Press'
  $press.Location = New-Object System.Drawing.Point(16, 38)
  $press.Size = New-Object System.Drawing.Size(120, 30)
  # the count shows: a window that reacts to a click changes, as real ones do
  $count = New-Object System.Windows.Forms.Label
  $count.Text = 'Pressed 0'
  $count.Location = New-Object System.Drawing.Point(150, 45)
  $count.Size = New-Object System.Drawing.Size(300, 18)
  $form.Controls.Add($count)
  $press.Add_Click({ $script:clicks++; $count.Text = "Pressed $($script:clicks)"; Say 'click' @{ n = $script:clicks } })
  $form.Controls.Add($press)

  $field.Add_TextChanged({ Say 'text' @{ value = $field.Text } })
  $field.Add_KeyDown({ param($sender, $e) if ($e.KeyCode -eq [System.Windows.Forms.Keys]::Return) { $e.SuppressKeyPress = $true; Say 'enter' } })
  $form.Add_KeyDown({ param($sender, $e) Say 'key' @{ key = $e.KeyCode.ToString() } })

  $rows = New-Object System.Windows.Forms.Panel
  $rows.AccessibleName = 'Rows'
  $rows.AutoScroll = $true
  $rows.Location = New-Object System.Drawing.Point(16, 112)
  $rows.Size = New-Object System.Drawing.Size(($W - 48), ($H - 168))
  for ($i = 0; $i -lt 200; $i++) {
    $row = New-Object System.Windows.Forms.Button
    $row.Text = "Row $i"
    $row.Location = New-Object System.Drawing.Point(8, ($i * 28))
    $row.Size = New-Object System.Drawing.Size(200, 26)
    $row.Tag = $i
    # the row that was pressed shows: a bot can tell that its press did something
    $row.Add_Click({ param($sender, $e) $count.Text = "Pressed $($script:clicks), last row pressed: Row $($sender.Tag)"; Say 'row' @{ n = $sender.Tag } })
    $rows.Controls.Add($row)
  }
  $form.Controls.Add($rows)

  # a wheel scroll raises no Scroll event on a panel: read its position
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 15
  $timer.Add_Tick({
    $pos = -$rows.AutoScrollPosition.Y
    # with how much of the list shows and how long it is: where a row is can be worked out from them
    if ($pos -ne $script:lastScroll) { $script:lastScroll = $pos; Say 'scroll' @{ pos = $pos; view = $rows.ClientSize.Height; total = 200 * 28 } }
    $focused = [object]::ReferenceEquals($form.ActiveControl, $field)
    if ($focused -ne $script:fieldFocused) { $script:fieldFocused = $focused; Say 'field' @{ on = $focused } }
  })
  $timer.Start()
} else {
  # the person's window: nothing the bot sends may land here
  $form.Add_MouseDown({ Say 'stray' @{ what = 'click' } })
  $form.Add_KeyDown({ param($sender, $e) if ($e.KeyValue -ne [BenchNative]::OwnKey) { Say 'stray' @{ what = 'key'; key = $e.KeyCode.ToString() } } })
  $field.Add_TextChanged({ if ($field.Text) { Say 'stray' @{ what = 'text'; value = $field.Text } } })
  [BenchNative]::WatchPointer()
}
$form.Controls.Add($field)

$run = [Action[string]] {
  param($line)
  $words = $line.Trim().Split(' ')
  switch ($words[0]) {
    'reset' {
      $field.Text = ''
      if ($rows) { $rows.AutoScrollPosition = New-Object System.Drawing.Point(0, 0); $script:lastScroll = 0 }
      $form.ActiveControl = $null
      Say 'reset'
    }
    'front' { if (-not [BenchNative]::TakeFront($form.Handle)) { $form.Activate() } }
    'park' { [void][BenchNative]::SetCursorPos([int]$words[1], [int]$words[2]) }
  }
}

$form.Add_Shown({ [BenchNative]::ReadCommands($form, $run); Say 'ready' })
[System.Windows.Forms.Application]::Run($form)
