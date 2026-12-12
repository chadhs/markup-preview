$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -ne 'true' -or -not $IsWindows) {
    throw 'Run this installer lifecycle check only on a disposable Windows GitHub Actions runner.'
}

$installers = @(Get-ChildItem release/*-win-x64-setup.exe)
if ($installers.Count -ne 1) { throw 'Expected exactly one Windows installer.' }
$installDirectory = Join-Path $env:LOCALAPPDATA 'Programs/markup-preview'
$executable = Join-Path $installDirectory 'Markup Preview.exe'
$uninstaller = Join-Path $installDirectory 'Uninstall Markup Preview.exe'
$shortcut = Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/Markup Preview.lnk'
$profile = Join-Path $env:APPDATA 'Markup Preview'
$sentinel = Join-Path $profile 'installer-test-preferences.txt'
$associations = @{
    org = 'com.chadhs.markup-preview.org'
    md = 'com.chadhs.markup-preview.markdown'
    markdown = 'com.chadhs.markup-preview.markdown'
    adoc = 'com.chadhs.markup-preview.asciidoc'
    asciidoc = 'com.chadhs.markup-preview.asciidoc'
}
if (Test-Path $installDirectory) { throw 'Refusing to replace an existing installation.' }

# Exercise an existing editor, a missing fallback, and the stale fallback
# left by old versions. Only the stale value should ever be removed.
$classes = 'HKEY_CURRENT_USER\Software\Classes'
$editor = 'MarkupPreview.TestEditor'
$defaults = @{ org = $editor; adoc = $editor }
foreach ($extension in $associations.Keys) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Classes\.$extension")
    try {
        if ($defaults.ContainsKey($extension)) {
            $key.SetValue('', $editor)
        } elseif ($extension -eq 'md') {
            $key.SetValue('', $associations.md)
        } else {
            $key.DeleteValue('', $false)
        }
    } finally { $key.Dispose() }
    [Microsoft.Win32.Registry]::SetValue("$classes\.$extension\OpenWithProgids", $editor, '')
}

function Test-FileHandlers([bool]$installed) {
    foreach ($extension in $associations.Keys) {
        $class = $associations[$extension]
        $default = [Microsoft.Win32.Registry]::GetValue("$classes\.$extension", '', $null)
        if ($defaults[$extension] -ne $default) { throw "Unexpected default for .$extension ($default)" }
        $openWith = Get-Item "HKCU:\Software\Classes\.$extension\OpenWithProgids"
        if ($openWith.GetValueNames() -notcontains $editor) { throw "Lost another handler for .$extension" }
        if (($openWith.GetValueNames() -contains $class) -ne $installed) { throw "Incorrect Open with registration for .$extension" }
        if (-not $installed) {
            if (Test-Path "HKCU:\Software\Classes\$class") { throw "Uninstall left file registration $class behind." }
            continue
        }
        $command = (Get-Item "HKCU:\Software\Classes\$class\shell\open\command").GetValue('')
        if ($command -ne "`"$executable`" `"%1`"") { throw "Incorrect file-opening command: $command" }
    }
}

function Install-Application {
    $installerProcess = Start-Process -FilePath $installers[0].FullName -ArgumentList '/S' -Wait -PassThru
    if ($installerProcess.ExitCode -ne 0) { throw "Installer exited with $($installerProcess.ExitCode)." }
    foreach ($file in @($executable, $uninstaller, $shortcut)) {
        if (-not (Test-Path $file)) { throw "Installation is missing $file" }
    }
    Test-FileHandlers $true
}

try {
    Install-Application
    New-Item -ItemType Directory -Force $profile | Out-Null
    Set-Content -Path $sentinel -Value 'Keep reader preferences' -NoNewline
    $env:MARKUP_PREVIEW_EXECUTABLE = $executable
    & node scripts/smoke.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Installed application smoke test failed.' }
    Install-Application
    if ((Get-Content $sentinel -Raw) -ne 'Keep reader preferences') { throw 'Reinstall changed app data.' }
} finally {
    Remove-Item Env:MARKUP_PREVIEW_EXECUTABLE -ErrorAction SilentlyContinue
    if (Test-Path $uninstaller) {
        $uninstallProcess = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
        if ($uninstallProcess.ExitCode -ne 0) { throw "Uninstaller exited with $($uninstallProcess.ExitCode)." }
        $deadline = (Get-Date).AddSeconds(30)
        while ((Test-Path $executable) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 }
        if (Test-Path $executable) { throw 'Uninstall left the application executable behind.' }
        if (Test-Path $shortcut) { throw 'Uninstall left the Start menu shortcut behind.' }
        Test-FileHandlers $false
        if (Test-Path $sentinel) {
            if ((Get-Content $sentinel -Raw) -ne 'Keep reader preferences') { throw 'Uninstall changed app data.' }
        } else { throw 'Uninstall removed app data.' }
    }
    Remove-Item $sentinel -ErrorAction SilentlyContinue
}
Write-Output 'Windows installer passed: install, Open with, legacy cleanup, smoke, reinstall and uninstall with editor defaults and app data preserved.'
