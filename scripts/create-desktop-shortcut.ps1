param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Lagent'),
  [string]$ServerUrl = 'https://lagent.site'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $InstallDir 'Lagent.exe'
if (-not (Test-Path $exe)) {
  throw "未找到 $exe。请先运行 npm run desktop:build 并安装，或用 -InstallDir 指定安装目录。"
}

# 只接受 HTTPS 根地址；本机开发服务单独允许 http://localhost|127.0.0.1:<端口>。
$uri = $null
if (-not [Uri]::TryCreate($ServerUrl, [UriKind]::Absolute, [ref]$uri) -or $uri.AbsolutePath -ne '/' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo) {
  throw "服务地址必须是根地址：$ServerUrl"
}
$isLocal = $false
if ($uri.Scheme -eq 'https') {
  $isLocal = $false
} elseif ($uri.Scheme -eq 'http') {
  $isLocal = @('localhost', '127.0.0.1', '[::1]') -contains $uri.Host.ToLower()
  if (-not $isLocal) { throw '只有本机开发服务可以使用 HTTP，其他服务必须使用 HTTPS。' }
} else {
  throw '服务地址必须以 https:// 开头（本机服务可用 http://127.0.0.1:<端口>）。'
}
$ServerUrl = $uri.GetLeftPart([UriPartial]::Authority)

$connection = Join-Path (Join-Path $env:APPDATA 'Lagent') 'connection.json'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $connection) | Out-Null
[System.IO.File]::WriteAllText($connection, ('{"serverUrl":"' + $ServerUrl + '"}'), (New-Object System.Text.UTF8Encoding($false)))

if ($isLocal) {
  # 本机模式：先用 VBS 启动器拉起 node 服务，再打开安装版。
  $template = @'
Set sh = CreateObject("WScript.Shell")
Function ServerUp()
  ServerUp = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.XMLHTTP")
  http.Open "GET", "__SERVER_URL__/api/health", False
  http.Send
  If Err.Number = 0 And http.Status = 200 Then ServerUp = True
  On Error GoTo 0
End Function
If Not ServerUp() Then
  sh.Environment("PROCESS")("LAGENT_WORK_ENABLED") = "1"
  rem 与「启动 Lagent.cmd」一致：本机模式默认允许外部执行器（Claude Code、Codex、ACP 等），
  rem 否则设置页勾选了执行器，派任务时仍会被服务级开关拒绝。
  sh.Environment("PROCESS")("LAGENT_ALLOW_EXTERNAL_EXECUTORS") = "1"
  sh.Run "node ""__REPO__\server\index.js""", 0, False
  For i = 1 To 40
    WScript.Sleep 500
    If ServerUp() Then Exit For
  Next
End If
sh.Run """__INSTALL_DIR__\Lagent.exe""", 1, False
'@
  $vbsPath = Join-Path $InstallDir 'Lagent Launcher.vbs'
  $script = $template.Replace('__SERVER_URL__', $ServerUrl).Replace('__REPO__', $repo).Replace('__INSTALL_DIR__', $InstallDir)
  [System.IO.File]::WriteAllText($vbsPath, $script, [System.Text.Encoding]::Unicode)
  $targetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
  $arguments = '"' + $vbsPath + '"'
  $description = 'Lagent · Agent 工作台（自动启动本机服务）'
} else {
  # 云端模式：直接打开安装版，连服务器，不依赖本机服务。
  $vbsPath = Join-Path $InstallDir 'Lagent Launcher.vbs'
  if (Test-Path $vbsPath) { Remove-Item $vbsPath -Force }
  $targetPath = $exe
  $arguments = ''
  $description = "Lagent · Agent 工作台（连接 $ServerUrl）"
}

# 独立 .ico：避免 Windows 按 exe 路径缓存旧图标，也方便以后单独换图标。
$icoSource = Join-Path $repo 'build\icon.ico'
$icoPath = Join-Path $InstallDir 'Lagent.ico'
if (Test-Path $icoSource) { Copy-Item $icoSource $icoPath -Force }
else { $icoPath = $exe }

$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'))) {
  $lnk = $shell.CreateShortcut((Join-Path $folder 'Lagent.lnk'))
  $lnk.TargetPath = $targetPath
  $lnk.Arguments = $arguments
  $lnk.WorkingDirectory = $InstallDir
  $lnk.IconLocation = $icoPath + ',0'
  $lnk.Description = $description
  $lnk.Save()
}

Write-Output "快捷方式已创建：$(Join-Path ([Environment]::GetFolderPath('Desktop')) 'Lagent.lnk')"
Write-Output "连接地址：$ServerUrl"
Write-Output "启动方式：$(if ($isLocal) { '本机服务（VBS 启动器）' } else { '直连服务器（无本机服务）' })"
