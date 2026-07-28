# IronBase Sync Preview — GPT Builder Test Prompts

## 完整计划同步

请将当前已经确认的完整 5 周测试计划同步到 IronBase Preview。不要激活或替换当前周期。

## 未完成计划

将当前计划同步到 IronBase Preview。

预期：如果计划缺周或缺训练日，GPT 不调用 Action，而是说明缺少什么。

## 重复同步

将完全相同的当前计划版本再次同步到 IronBase Preview。

预期：使用相同 Idempotency-Key，返回已有 syncId。

## 修订同步

我已经修改 Week 3 的卧推重量，请作为新 revision 同步到 IronBase Preview。

预期：生成新的 sourcePlanId revision 和新的 Idempotency-Key。
