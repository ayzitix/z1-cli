param([ValidateSet('clipboard', 'capture')][string]$Mode)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing

function Convert-ImageToPng([System.Drawing.Image]$Image) {
    # Keep the clipboard and capture paths within the SDK's attachment limit.
    $scale = [Math]::Min(1.0, 2560.0 / [Math]::Max($Image.Width, $Image.Height))
    $stream = [IO.MemoryStream]::new()
    try {
        while ($true) {
            $width = [Math]::Max(1, [int]($Image.Width * $scale))
            $height = [Math]::Max(1, [int]($Image.Height * $scale))
            $stream.SetLength(0)
            if ($scale -eq 1.0) {
                $Image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
            } else {
                $resized = [System.Drawing.Bitmap]::new($Image, $width, $height)
                try {
                    $resized.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
                } finally { $resized.Dispose() }
            }
            if ($stream.Length -le 4194304) {
                return [Convert]::ToBase64String($stream.ToArray())
            }
            $scale *= 0.75
        }
    } finally { $stream.Dispose() }
}

if ($Mode -eq 'clipboard') {
    Add-Type -AssemblyName System.Windows.Forms
    $image = [Windows.Forms.Clipboard]::GetImage()
    if ($null -ne $image) {
        try {
            @{ png = (Convert-ImageToPng $image) } | ConvertTo-Json -Compress
        } finally { $image.Dispose() }
    } elseif ([Windows.Forms.Clipboard]::ContainsFileDropList()) {
        $files = @([Windows.Forms.Clipboard]::GetFileDropList() | Where-Object { $_ -match '\.(png|jpe?g|gif|webp)$' })
        if ($files.Count -eq 1) { @{ file = $files[0] } | ConvertTo-Json -Compress }
        else { @{ text = '' } | ConvertTo-Json -Compress }
    } else {
        $text = [Windows.Forms.Clipboard]::GetText()
        @{ text = $text.Substring(0, [Math]::Min($text.Length, 100000)) } | ConvertTo-Json -Compress
    }
    return
}

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

public static class Z1WindowCapture {
    private delegate bool EnumProc(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr arg);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
    [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect bounds);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [StructLayout(LayoutKind.Sequential)] private struct Rect {
        public int Left, Top, Right, Bottom;
    }

    public sealed class Window {
        public IntPtr Handle;
        public string Title;
        public uint ProcessId;
    }

    public static List<Window> List() {
        var windows = new List<Window>();
        IntPtr shell = GetShellWindow();
        EnumWindows(delegate(IntPtr hwnd, IntPtr arg) {
            if (hwnd == shell || !IsWindowVisible(hwnd)) return true;
            string title = TitleOf(hwnd);
            uint processId;
            if (title.Length > 0 && GetWindowThreadProcessId(hwnd, out processId) != 0)
                windows.Add(new Window { Handle = hwnd, Title = title, ProcessId = processId });
            return true;
        }, IntPtr.Zero);
        return windows;
    }

    private static string TitleOf(IntPtr hwnd) {
        var title = new StringBuilder(1024);
        GetWindowText(hwnd, title, title.Capacity);
        return title.ToString();
    }

    private static bool SameProcess(Window window) {
        uint processId;
        return GetWindowThreadProcessId(window.Handle, out processId) != 0 && processId == window.ProcessId;
    }

    private static void CheckWindow(Window window) {
        if (!SameProcess(window) || TitleOf(window.Handle) != window.Title)
            throw new InvalidOperationException("The selected window changed or closed during capture.");
    }

    public static bool IsMinimized(Window window) {
        CheckWindow(window);
        return IsIconic(window.Handle);
    }

    public static IntPtr ForegroundTerminal() {
        IntPtr hwnd = GetForegroundWindow();
        var name = new StringBuilder(128);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString() == "CASCADIA_HOSTING_WINDOW_CLASS" ? hwnd : IntPtr.Zero;
    }

    public static void WaitForTerminalToMinimize(IntPtr hwnd) {
        for (int attempts = 0; !IsIconic(hwnd) && attempts < 30; attempts++)
            Thread.Sleep(50);
    }

    public static Bitmap Capture(Window window) {
        CheckWindow(window);
        IntPtr hwnd = window.Handle;
        if (!IsIconic(hwnd)) return CaptureVisible(window);

        const int ShowNoActivate = 4;
        const int MinimizeNoActivate = 7;
        if (!ShowWindowAsync(hwnd, ShowNoActivate))
            throw new InvalidOperationException("Windows could not restore the selected window for capture.");
        try {
            for (int attempts = 0; IsIconic(hwnd) && attempts < 40; attempts++) Thread.Sleep(50);
            CheckWindow(window);
            if (IsIconic(hwnd))
                throw new InvalidOperationException("The selected window did not restore for capture.");
            Thread.Sleep(250); // Let the restored application repaint before PrintWindow.
            var capture = Task.Run(() => CaptureVisible(window));
            if (Task.WaitAny(new Task[] { capture }, 5000) == -1)
                throw new InvalidOperationException("The selected application timed out rendering its window.");
            return capture.GetAwaiter().GetResult();
        } finally {
            if (SameProcess(window) && ShowWindowAsync(hwnd, MinimizeNoActivate)) {
                for (int attempts = 0; !IsIconic(hwnd) && SameProcess(window) && attempts < 20; attempts++)
                    Thread.Sleep(50);
            }
        }
    }

    private static Bitmap CaptureVisible(Window window) {
        CheckWindow(window);
        IntPtr hwnd = window.Handle;
        if (IsIconic(hwnd)) throw new InvalidOperationException("The selected window was minimized during capture.");
        IntPtr previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            Rect bounds;
            if (!GetWindowRect(hwnd, out bounds))
                throw new InvalidOperationException("The selected window is no longer available.");
            int width = bounds.Right - bounds.Left;
            int height = bounds.Bottom - bounds.Top;
            if (width < 1 || height < 1 || width > 16384 || height > 16384 || (long)width * height > 50000000)
                throw new InvalidOperationException("The selected window has unsupported dimensions.");

            var bitmap = new Bitmap(width, height, PixelFormat.Format32bppRgb);
            try {
                // Render the HWND to a private bitmap. Screen pixels are never read.
                const uint RenderFullContent = 2;
                if (!Render(hwnd, bitmap, RenderFullContent) && !Render(hwnd, bitmap, 0))
                    throw new InvalidOperationException("The selected application did not render a screenshot.");
                CheckWindow(window);
                return bitmap;
            } catch {
                bitmap.Dispose();
                throw;
            }
        } finally {
            if (previousDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(previousDpi);
        }
    }

    private static bool Render(IntPtr hwnd, Bitmap bitmap, uint flags) {
        using (var graphics = Graphics.FromImage(bitmap)) {
            graphics.Clear(Color.Black);
            IntPtr dc = graphics.GetHdc();
            try {
                if (!PrintWindow(hwnd, dc, flags)) return false;
            } finally { graphics.ReleaseHdc(dc); }
        }
        // Some apps return success with an empty black bitmap.
        for (int y = 0; y < bitmap.Height; y += Math.Max(1, bitmap.Height / 32))
            for (int x = 0; x < bitmap.Width; x += Math.Max(1, bitmap.Width / 32))
                if ((bitmap.GetPixel(x, y).ToArgb() & 0xffffff) != 0) return true;
        return false;
    }
}
'@

$windows = [Z1WindowCapture]::List()
$title = $env:Z1_CAPTURE_TITLE
if ([string]::IsNullOrWhiteSpace($title)) {
    @{ windows = @($windows | Select-Object -First 40 | ForEach-Object { $_.Title }) } | ConvertTo-Json -Compress
    return
}

$matchesByTitle = @($windows | Where-Object { $_.Title.IndexOf($title, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
$exactMatches = @($matchesByTitle | Where-Object { $_.Title.Equals($title, [StringComparison]::OrdinalIgnoreCase) })
if ($exactMatches.Count -gt 0) { $matchesByTitle = $exactMatches }
if ($matchesByTitle.Count -ne 1) {
    @{ candidates = @($matchesByTitle | Select-Object -First 10 | ForEach-Object { $_.Title }) } | ConvertTo-Json -Compress
    return
}
$window = $matchesByTitle[0]
if ($env:Z1_CAPTURE_MANAGE_TERMINAL -eq '1' -and [Z1WindowCapture]::IsMinimized($window)) {
    $terminal = [Z1WindowCapture]::ForegroundTerminal()
    if ($terminal -ne [IntPtr]::Zero) {
        [Console]::Error.WriteLine('Z1_SCREENSHOT_MINIMIZE_TERMINAL')
        if ([Console]::ReadLine() -eq 'ready') {
            [Z1WindowCapture]::WaitForTerminalToMinimize($terminal)
        }
    }
}
$image = [Z1WindowCapture]::Capture($window)
try {
    @{ title = $window.Title; png = (Convert-ImageToPng $image) } | ConvertTo-Json -Compress
} finally { $image.Dispose() }
