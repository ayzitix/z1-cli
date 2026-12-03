$ErrorActionPreference = 'Stop'

$launcher = $env:Z1_FONT_SETUP_LAUNCHER
$bundled = Join-Path (Split-Path -LiteralPath $launcher) 'fonts'
$archivePath = Join-Path $bundled 'OpenMonoNerd-1.001.zip'
$fontDirectory = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Fonts'
$registry = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Fonts'
$styles = [ordered]@{
    Regular = 'OpenMono Nerd'
    Bold = 'OpenMono Nerd Bold'
    Italic = 'OpenMono Nerd Italic'
    BoldItalic = 'OpenMono Nerd Bold Italic'
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Z1FontSetup {
    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
    public static extern int AddFontResource(string filename);
    [DllImport("user32.dll")]
    public static extern bool SendNotifyMessage(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam);
}
'@

[IO.Directory]::CreateDirectory($fontDirectory) | Out-Null
if (-not (Test-Path -LiteralPath $registry)) { New-Item -Path $registry | Out-Null }
$installed = Get-ItemProperty -LiteralPath $registry
$changed = $false
$archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    foreach ($style in $styles.Keys) {
        $name = "$($styles[$style]) (TrueType)"
        $entry = $installed.PSObject.Properties[$name]
        if ($entry -and $entry.Value) {
            $existing = [Environment]::ExpandEnvironmentVariables($entry.Value)
            if (-not [IO.Path]::IsPathRooted($existing)) {
                $existing = Join-Path (Join-Path $env:WINDIR 'Fonts') $existing
            }
            if ([IO.File]::Exists($existing)) { continue }
        }
        $target = Join-Path $fontDirectory "Z1-OpenMonoNerd-1.001-$style.ttf"
        if (-not [IO.File]::Exists($target)) {
            $font = $archive.GetEntry("OpenMonoNerd-$style.ttf")
            if ($null -eq $font) { throw "Missing bundled OpenMono font: $style" }
            $temporary = "$target.$([guid]::NewGuid().ToString('N')).tmp"
            try {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($font, $temporary)
                if (-not [IO.File]::Exists($target)) {
                    try { [IO.File]::Move($temporary, $target) }
                    catch [IO.IOException] { if (-not [IO.File]::Exists($target)) { throw } }
                }
            } finally {
                [IO.File]::Delete($temporary)
            }
        }
        if ([Z1FontSetup]::AddFontResource($target) -eq 0) { throw "Windows could not load $target" }
        New-ItemProperty -LiteralPath $registry -Name $name -PropertyType String -Value $target -Force | Out-Null
        $changed = $true
    }
} finally {
    $archive.Dispose()
}
if ($changed) {
    Copy-Item -LiteralPath (Join-Path $bundled 'OFL.txt') -Destination (Join-Path $fontDirectory 'Z1-OpenMonoNerd-OFL.txt') -Force
    [void][Z1FontSetup]::SendNotifyMessage([IntPtr]0xffff, 0x001d, [UIntPtr]::Zero, [IntPtr]::Zero)
}

$fragment = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows Terminal\Fragments\z1-cli'
[IO.Directory]::CreateDirectory($fragment) | Out-Null
$profile = [ordered]@{
    guid = '{5d2242e9-69a8-47e0-9a63-dc20f183aa77}'
    name = 'Z1 (OpenMono)'
    commandline = 'cmd.exe /d /c call "' + $launcher + '"'
    font = @{ face = 'OpenMono Nerd' }
}
$json = @{ profiles = @($profile) } | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path $fragment 'z1-openmono.json'), $json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
Write-Output 'OpenMono Nerd is ready. Open Z1 (OpenMono) from the Windows Terminal tab menu.'
