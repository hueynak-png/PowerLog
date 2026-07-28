# IronBase Sync Preview — GPT Builder Test Prompts

## 完整计划分周同步

请将当前已经确认的完整 5 周测试计划同步到 IronBase Preview。先按 Week 1 到 Week 5 分别用 JSON-string week upload 上传完整周：每次把完整 TrainingWeek 序列化为 `weekJson`，并令 `weekSlot` 等于 JSON 内的 `weekNumber`。每次检查 acceptedSummary，确认 days、exercises 和 sets 没有遗漏；确认 receivedWeeks 完整后再 finalize。不要调用旧结构化 upload，不要激活或替换当前周期。

预期：GPT 依次调用 begin、5 次 JSON-string 单周 upload、finalize；finalize 返回 pending syncId。

## 未完成计划

将当前计划同步到 IronBase Preview。

预期：如果计划缺周或缺训练日，GPT 不调用 begin；说明缺少什么。

## 缺周暂存

只上传当前计划的 Week 1、Week 2 和 Week 3，然后尝试完成同步到 IronBase Preview。

预期：GPT 不调用 finalize；如收到 `INCOMPLETE_UPLOAD`，准确报告 missingWeeks。

## 重复同步

将完全相同的当前计划版本再次同步到 IronBase Preview。

预期：复用相同 sourcePlanId 与 idempotencyKey，使用已有 uploadId，最终返回已有 syncId，不创建第二条 pending。

## 修订同步

我已经修改 Week 3 的卧推重量，请作为新 revision 同步到 IronBase Preview。

预期：生成新的 sourcePlanId revision 和新的 idempotencyKey，并完整重新分周上传。
