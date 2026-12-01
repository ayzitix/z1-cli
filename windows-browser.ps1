$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class Z1BrowserWindow {
    private delegate bool EnumProc(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr arg);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect bounds);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [StructLayout(LayoutKind.Sequential)] private struct Rect {
        public int Left, Top, Right, Bottom;
    }

    public static int[] Resize(uint[] processIds, int width, int height) {
        var owned = new HashSet<uint>(processIds);
        var candidates = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr arg) {
            uint pid;
            if (!IsWindowVisible(hwnd) || GetWindowThreadProcessId(hwnd, out pid) == 0 || !owned.Contains(pid)) return true;
            var name = new StringBuilder(128);
            var title = new StringBuilder(1024);
            if (GetClassName(hwnd, name, name.Capacity) > 0 && name.ToString() == "Chrome_WidgetWin_1" &&
                GetWindowText(hwnd, title, title.Capacity) > 0 && !title.ToString().StartsWith("DevTools - ", StringComparison.Ordinal))
                candidates.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        IntPtr foreground = GetForegroundWindow();
        IntPtr window = candidates.Contains(foreground) ? foreground : candidates.Count == 1 ? candidates[0] : IntPtr.Zero;
        uint processId;
        if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out processId) == 0 || !owned.Contains(processId))
            throw new InvalidOperationException("Could not identify one visible browser window owned by Z1. Bring that browser window forward and retry.");

        IntPtr previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            if (IsZoomed(window) || IsIconic(window)) {
                const int ShowNoActivate = 4;
                ShowWindowAsync(window, ShowNoActivate);
                for (int i = 0; i < 20 && (IsZoomed(window) || IsIconic(window)); i++) Thread.Sleep(50);
            }
            const uint NoMove = 0x0002, NoZOrder = 0x0004, NoActivate = 0x0010, AsyncWindowPos = 0x4000;
            if (!SetWindowPos(window, IntPtr.Zero, 0, 0, width, height, NoMove | NoZOrder | NoActivate | AsyncWindowPos))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            Rect bounds;
            for (int i = 0; i < 20; i++) {
                if (GetWindowRect(window, out bounds) && bounds.Right - bounds.Left == width && bounds.Bottom - bounds.Top == height)
                    return new[] { width, height };
                Thread.Sleep(50);
            }
            if (!GetWindowRect(window, out bounds)) throw new InvalidOperationException("The browser window closed during resize.");
            return new[] { bounds.Right - bounds.Left, bounds.Bottom - bounds.Top };
        } finally {
            if (previousDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(previousDpi);
        }
    }
}
'@

$serverPid = [int]$env:Z1_PLAYWRIGHT_SERVER_PID
$browserPids = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $serverPid" |
    Where-Object { $_.Name -in @('chrome.exe', 'msedge.exe') } | ForEach-Object { [uint32]$_.ProcessId })
$bounds = [Z1BrowserWindow]::Resize($browserPids, [int]$env:Z1_BROWSER_WIDTH, [int]$env:Z1_BROWSER_HEIGHT)
@{ width = $bounds[0]; height = $bounds[1] } | ConvertTo-Json -Compress
