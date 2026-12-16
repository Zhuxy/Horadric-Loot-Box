# 编年史跨平台验收与只读受限发布说明

2026-12-15 · **用户接受 Mac 与 iOS 的只读浏览基础，推迟写入。** T3 截断页缺陷已修复并通过本地复测。授权配对 0/8，无真机或游戏重读证据，平台持久化事务未接入。完整互通和写入验收仍未通过。

## 面向用户的说明

可按角色或分区浏览暗金与套装，按名称、部位、档次和库存状态筛选，查看装备属性与背包。使用已导入图片，缺图时显示备用图标。发现历史未知，不提供收录总数。尚未建立、仓库为空与读取失败分别显示。共享档页不完整或含未知页外数据时，显示库存不可用并保留原件。存入、取出、交换按钮禁用，界面说明游戏兼容性尚未验证。浏览不会创建侧文件。

## 依据和决策

对照 [SPEC](../workbench/02-chronicle/01-chronicle-porting-study/03-chronicle-feature-spec.md)、[样本记录](chronicle-fixture-review.md)、[2.5](../workbench/02-chronicle/05-chronicle-shared-storage-transactions/reports/report.md)、[2.6](../workbench/02-chronicle/06-chronicle-mac-ui/reports/report.md) 和 [2.7](../workbench/02-chronicle/07-chronicle-mobile-ui/reports/report.md)。

- D1 目标为 SWVT v1 互通。D2 首版只显示未知，持有量和物品标志不作为发现证据。
- D3 当前角色背包单件、显式确认、同键交换。D4 同授权根、模式及普通/专家分区共享。D5 限合格暗金和套装件，不批量。
- D6 Mac 和 iOS 各自验证，同步提供只读浏览，写入无放行日期。D7 未来首次确认存入才建库，每笔立即持久化，取空留合法空文件。须保证快照空间，成功复验后清理临时快照，失败或未决保留至用户处理，不自动淘汰。
- D8 已有交互预览，正式界面使用用户资源与项目备用图标。预览和测试替身不能证明游戏兼容。

## 本地证据

Codex，macOS 27.2.1（26B131）arm64，Node 23.11.0，Vitest 3.2.7。项目 HEAD 02be0c5 加工作区交付，未固定独立发行构建。平台读取使用内存替身，真实 Store 和 MobileStore 消费合成 v99 角色物品版本上下文、格式 2 赛季 7 的共享页、SWVT v1 和项目单件 Demon Machine（表 ID 199，含镶嵌物）。历史页仅测试不透明字节保留。八种组合是合成覆盖，授权配对仍为 **0/8**。未运行真实游戏、完整 Mac 客户端或 iOS 真机。

2.5 返工后串行运行 `tests/chronicle-*.test.ts`，8 文件 60 项全部通过，其中 2.8 验收用例 11/11 通过。`tsc --noEmit` 通过。下表测试名均省略 tests/chronicle- 前缀与 .test.ts 后缀。

|项目|Mac 证据|iOS 证据|未通过或待补|
|---|---|---|---|
|T1 关联|acceptance、platform，合成 8 组合|同组输入经 MobileStore|原生授权、别名、跨根和实际目录绑定待测。2.5 原生隔离测试仅作历史参考|
|T2 协议|swvault、catalog、acceptance，损坏、缺失、重复键、长度及版本边界|共用解析器，坏尾后清空旧库存|1024 条仅测计数边界，未证明满库合法实例|
|T3 保全|acceptance 原截断复现及多页往返通过|platform 双端回归通过，残片和未知尾部均锁定|本地缺陷已关闭。swvault 覆盖旧新版、标志和镶嵌，缺真实多页档与游戏重读|
|T4 浏览|mac-ui，WebKit 键盘、筛选、切换和图片回退|mobile-ui，WebKit 触控、窄屏、切换及回退|未验用户资源包与真机。D2 仅未知|
|T5 移动|transactions 合成存取、首建、取空、交换、满包、取消，桌面禁写|移动模拟确认、取消和满包，生产禁写|未验真实实例守恒、任务件及合法满库全路径|
|T6 隔离|transactions 跨角色、并发、外改，acceptance 重复提交被拒|同一硬门禁，mobile-ui 模拟旋转、连点和前后台|缺真实双窗口、自动保存和外部进程互斥证明|
|T7 恢复|transactions 七个中断点、两次替换点落盘复开、空间不足与损坏|共享逻辑及模拟恢复界面|生产清单、启动恢复、进程终止和真实设备空间保证均未验|
|T8 迁移|无真实整组备份还原与游戏再导入|import-export 在 Mac Foundation 运行选择器，验证目录保留、差异拒绝|SWPG 有合成不变断言，旧 JSON、托盘、其他角色、双端备份还原与游戏闭环待验|

## T3 复核与发布边界

[原验收用例](../tests/chronicle-acceptance.test.ts) 在完整 68 字节页后追加下一页头的前 24 字节。2.5 已在 [共享校验](../src/state/chronicle.ts) 拒绝非空 trailing，库存从错误的 loaded 改为 unavailable。[双端回归](../tests/chronicle-platform.test.ts) 同时验证原件不变和完整档重新加载。首次退回及复核过程见[报告](../workbench/02-chronicle/08-chronicle-cross-platform-acceptance/reports/report.md)。

本版保留生产 `canWrite=false` 和 `commit → blocked`。用户本轮不提供配对样本或真机环境，只读交付到此收尾。模拟可写界面和隔离事务结果不授权真实写入，生产恢复入口也不能执行整组回滚。

若未来重新启动写入，须由 2.5 完成原生事务、启动恢复、互斥及空间保证，协调者安排候选构建和双端设备，用户明确授权隔离副本并先保留原始备份与摘要。逐平台补验 T1–T8，核对实例数量、镶嵌内容和无关文件字节，验证替换与恢复中止、外部改档锁定、整组备份还原及游戏重读再导回。证据齐备后再单独评审写入放行。
