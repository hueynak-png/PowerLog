# IronBase Sync Preview — Custom GPT 配置说明

这份配置只连接 Preview Worker，不连接 Vercel Preview Web、Production Worker 或 Production Web。

1. 打开 ChatGPT Web，创建新的自定义 GPT。
2. 名称填写 `IronBase Sync Preview`，并保持 GPT 私有，仅自己可见。
3. 不启用 Apps。
4. 打开 **Actions**，导入 `ironbase-preview-openapi.yaml`。
5. 在 Authentication 中选择 **API Key**，Auth type 选择 **Bearer**。
6. 仅在 GPT Builder 的密钥输入框中填入 Preview `CHATGPT_SYNC_WRITE_SECRET`。不要把它写入 Instructions、OpenAPI、测试提示、仓库文件或聊天记录。
7. 将 `ironbase-preview-gpt-instructions.md` 的内容粘贴进 GPT Instructions。
8. 在 GPT Builder Preview 中使用 `preview-test-prompts.md` 进行测试。新的 Schema 只暴露 begin、单周 upload 与 finalize 三个 Action；不要添加旧单次完整计划接口。
9. 不配置 Production URL，不公开发布，也不提交到 GPT Store。

Action 域名仅为 `powerlog-backend-preview.powerlog-api.workers.dev`。如果 Business workspace 阻止该域名，请记录需要允许的 Preview Worker domain；本轮不要修改 workspace policy。
