# 代码签名与发布验证 / Code Signing

Windows 安装包由 electron-builder 生成（见 `electron-builder.yml`、`npm run desktop:build`）。
本地开发构建默认**不签名**（`signExecutable: false`），便于无证书环境出包；正式发布必须在发布机上注入代码签名证书，并验证产物签名。

## Windows（Authenticode）

electron-builder 读取以下环境变量（二选一，推荐使用 CI Secret 注入，不要提交到仓库）：

| 变量 | 说明 |
| --- | --- |
| `CSC_LINK` | 证书文件路径或 base64 PFX（也可用 `WIN_CSC_LINK`） |
| `CSC_KEY_PASSWORD` | 证书密码（也可用 `WIN_CSC_KEY_PASSWORD`） |
| `CSC_TIMESTAMP_URL` | 可选，时间戳服务地址，默认使用公共时间戳 |

发布步骤（PowerShell）：

```powershell
$env:CSC_LINK = "C:\release-certs\lagent-signing.pfx"
$env:CSC_KEY_PASSWORD = "<从密钥管理器读取>"
npm.cmd run build
npm.cmd run desktop:build
Get-AuthenticodeSignature .\..\release\Lagent-Setup-2.8.1-x64.exe | Format-List Status,SignerCertificate,TimeStamperCertificate
```

验收标准：

- `Status` 为 `Valid`；
- 签名者证书主题与发布主体一致，含有效时间戳；
- `npm run gate:release` 或发布门禁接口中 `codeSigning: true`，且 `unsignedArtifacts` 为空；
- GitHub Release 上传的安装包 `digest` 与本地 `sha256sum`/`Get-FileHash` 一致。

## macOS / Linux 说明

- macOS 如后续提供构建，使用 `CSC_LINK` / `CSC_KEY_PASSWORD`（Developer ID Application）与 `notarytool` 公证；未签名/未公证的产物不得作为正式发布。
- Linux 发布包提供 SHA-256 校验和与签名文件（如 `SHA256SUMS`、`SHA256SUMS.sig`），由发布维护者用离线密钥签名并在 Release 中附公钥指纹。

## 安全约束

- 证书与密码只放在发布机/CI Secret，不写入仓库、日志或打包配置；
- 不在 Issue/PR 中贴出证书内容；
- 签名失败时不得绕过门禁发布。
