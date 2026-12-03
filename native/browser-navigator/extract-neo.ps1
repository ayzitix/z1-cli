param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][string]$Output
)
$ErrorActionPreference = 'Stop'

# Read the Chromium mini-installer's archive resource without executing the installer.
Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class NeoInstallerArchive {
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadLibraryEx(string path, IntPtr reserved, uint flags);

    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindResource(IntPtr module, string name, string type);

    [DllImport("kernel32", SetLastError = true)]
    static extern IntPtr LoadResource(IntPtr module, IntPtr resource);

    [DllImport("kernel32")]
    static extern IntPtr LockResource(IntPtr resource);

    [DllImport("kernel32")]
    static extern uint SizeofResource(IntPtr module, IntPtr resource);

    [DllImport("kernel32")]
    static extern bool FreeLibrary(IntPtr module);

    public static void Extract(string installer, string output) {
        const uint LoadLibraryAsDataFile = 2;
        IntPtr module = LoadLibraryEx(installer, IntPtr.Zero, LoadLibraryAsDataFile);
        if (module == IntPtr.Zero) throw new Win32Exception();
        try {
            IntPtr resource = FindResource(module, "chrome.packed.7z", "B7");
            if (resource == IntPtr.Zero) throw new Win32Exception();
            int size = checked((int)SizeofResource(module, resource));
            IntPtr data = LockResource(LoadResource(module, resource));
            if (data == IntPtr.Zero || size == 0) throw new InvalidDataException("Neo archive is empty.");
            byte[] buffer = new byte[Math.Min(size, 1024 * 1024)];
            using (FileStream stream = File.Open(output, FileMode.CreateNew, FileAccess.Write)) {
                for (int offset = 0; offset < size;) {
                    int length = Math.Min(buffer.Length, size - offset);
                    Marshal.Copy(IntPtr.Add(data, offset), buffer, 0, length);
                    stream.Write(buffer, 0, length);
                    offset += length;
                }
            }
        } finally {
            FreeLibrary(module);
        }
    }
}
"@

[NeoInstallerArchive]::Extract($Installer, $Output)
