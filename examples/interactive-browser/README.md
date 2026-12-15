# 可交互浏览器脚本示例

配合本地联调站点运行，不访问任意外部网站：

```bash
node scripts/browser-site-fixture.mjs
```

把打印出的地址替换脚本里的 `{BASE}`，在项目「可交互浏览器」里开启后按步骤执行。
- `search.json`：搜索（填关键词 + 提交，提交前需要人工审批）
- `form.json`：表单填写（两个字段 + 提交，提交前需要人工审批）
- `paginate.json`：分页读取（连续点下一页读取第三页内容）
- `extract-screenshot.json`：提取页面元素文本并把截图保存到工单产物目录
