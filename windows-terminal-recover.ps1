# Runs from z1.cmd when Node exited without releasing the terminal.
if ([Console]::IsOutputRedirected) { return }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class Z1ConsoleRecovery {
    [DllImport("kernel32.dll")] private static extern IntPtr GetStdHandle(int handle);
    [DllImport("kernel32.dll")] private static extern bool GetConsoleMode(IntPtr handle, out uint mode);
    [DllImport("kernel32.dll")] private static extern bool SetConsoleMode(IntPtr handle, uint mode);

    public static void Reset(bool alternate) {
        IntPtr input = GetStdHandle(-10);
        uint inputMode;
        if (GetConsoleMode(input, out inputMode)) {
            // Restore processed, line and echo input; drop raw VT input.
            SetConsoleMode(input, (inputMode | 0x0007u) & ~0x0200u);
        }
        IntPtr output = GetStdHandle(-11);
        uint outputMode;
        bool haveMode = GetConsoleMode(output, out outputMode);
        if (haveMode) SetConsoleMode(output, outputMode | 0x0005u);
        try {
            Console.Write("\u001b[?1000l\u001b[?1002l\u001b[?1006l" + (alternate ? "\u001b[?1049l" : "") +
                "\u001b[?2004l\u001b[0m\u001b[?7h\u001b[?25h\u001b[r\r");
        } finally {
            if (haveMode) SetConsoleMode(output, outputMode);
        }
    }
}
'@

[Z1ConsoleRecovery]::Reset([IO.File]::ReadAllText($env:Z1_TERMINAL_GUARD) -eq 'alternate')
