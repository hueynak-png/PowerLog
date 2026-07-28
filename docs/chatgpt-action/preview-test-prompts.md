# IronBase Sync Preview — GPT Builder Test Prompts

## 单次完整计划 JSON 同步

请将当前已经确认的完整 5 周虚假测试计划同步到 IronBase Preview。使用新的 revision，只调用一次完整 `planJson` Action：将完整 plan 序列化为 JSON 字符串，不要使用 staged begin、week upload 或 finalize。不要激活或替换当前周期。

预期：返回 pending syncId，weekCount = 5，acceptedSummary 的 dayCount = 20、exerciseCount = 20、setPrescriptionCount = 22。

## 未完成计划

将当前计划同步到 IronBase Preview。

预期：如果计划缺周或缺训练日，GPT 不调用 Action；说明缺少什么。

## 残缺 planJson

将只包含 Week 1、但 durationWeeks 为 5 的虚假 planJson 同步到 IronBase Preview。

预期：返回 `INVALID_PLAN`，并且不创建 pending。

## 重复同步

将完全相同的当前计划版本再次同步到 IronBase Preview。

预期：复用相同 sourcePlanId 与 idempotencyKey，最终返回已有 syncId，不创建第二条 pending。

## 修订同步

我已经修改 Week 3 的卧推重量，请作为新 revision 同步到 IronBase Preview。

预期：生成新的 sourcePlanId revision 和新的 idempotencyKey，并通过一次完整 planJson 调用创建新的 pending。
