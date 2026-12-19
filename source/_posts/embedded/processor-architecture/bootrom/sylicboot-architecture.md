---
title: "SylicBoot 软件架构"
date: 2026-12-16 10:56:00
categories: [嵌入式开发, 处理器架构, BootROM]
tags: [bootrom, sylicboot, code-analysis]
permalink: 2026/12/16/sylicboot-architecture/
---

SylicBoot 是一个同步执行的 C11 启动核心。平台从复位入口调用 [`br_boot()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c#L220)，核心选择镜像、检查可执行条件，最后把经过验证的字节和目标地址交给平台。**一次启动最多调用一次 `handoff`**。平台接手之后，即使移交返回错误，核心也不会再选其他镜像。

高速读出的数据有误时，好的镜像也可能校验失败。核心先在传输层处理可恢复的故障。SPI NOR 可在同一槽降速重读载荷，UART 和 USB 可重发一个数据块。确认镜像损坏后才考虑换槽，介质故障则可能触发换源。每一步都要检查错误来自哪个阶段，以及驱动能否恢复到已知状态。

## 1. 分层与依赖

![模块分层与依赖](sylicboot-architecture/architecture-1.svg)

<details><summary>查看 Mermaid 源码</summary>

```mermaid
flowchart TB
    Entry["平台入口"] --> Boot["br_boot<br/>启动编排"]
    Boot --> Image["br_try_image<br/>镜像处理"]
    Boot --> Select["br_ab_select<br/>只读选择"]
    Boot --> Macro["br_macro_run<br/>受限宏执行"]
    Boot --> DL["br_dl<br/>下载会话"]
    Boot --> Probe["br_flash_discover<br/>SPI NOR 能力发现"]
    Boot --> Plan["br_flash_negotiate<br/>基础读与载荷读计划"]
    Image --> Macro
    Image --> DL
    Image --> Plan
    Boot --> Flash["br_flash_ops<br/>可选 SPI NOR 接口"]
    Image --> Flash
    Probe --> Flash
    Boot --> HAL["平台回调<br/>br_hal 及各模块接口"]
    Flash --> HAL
    Image --> HAL
    Macro --> HAL
    DL --> HAL
    Select --> HAL
    App["运行中的系统"] --> Update["br_ab_stage / br_ab_confirm"]
    Update --> Store["br_ab_store<br/>独立的写入授权"]
    HAL -.-> Board["板级驱动"]
    HAL -.-> Mock["主机 Mock"]
    Board -.-> Ctrl["可选控制器时序 br_ctrl"]
    Mock --> Ctrl
```

</details>

图中实线表示调用依赖，虚线表示可替换的适配关系。读写介质的权限在接口上分开。启动时交给选择器的 [`br_ab_source`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_ab.h) 只有读取能力。应用侧升级需要单独取得 `br_ab_store`，并由平台限定擦写范围。

| 模块 | 负责的决定 | 交给下层的操作 |
|---|---|---|
| [启动编排](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c) | 采用哪份请求、尝试顺序、失败出口、何时关闭和移交 | 平台准备、快照、端口操作、状态发布、停机 |
| [镜像处理](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_image.c) | 解析 BOR1、判断范围、安排检查顺序、标记镜像损坏 | 读取字节、摘要比较、认证、解密、内存就绪 |
| [SPI NOR 能力发现](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_sfdp.c) | 解析器件标识和 SFDP，核对可信器件表，确定可用读指令 | 在基础模式读取三字节 JEDEC ID 和指定偏移的 SFDP |
| [SPI NOR 读计划](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_flash.c) | 求器件、控制器、板级和镜像请求的交集，确定寻址方式与尝试顺序 | 只计算计划。启动编排和镜像处理按阶段调用驱动应用配置 |
| [双镜像](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_ab.c) | 选择有效记录、生成槽顺序、发布新一代记录 | 有序读写与持久化，复位由调用方执行 |
| [宏解释器](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_macro.c) | 预检整段程序、约束跳转和预算、执行条件分支 | 核准每次访问，执行读写、映射、延时与搬运 |
| [下载协议](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_download.c) | 协商速率、请求偏移、验证响应、按块重试 | 整帧收发、切换速率和等待稳定 |
| [控制器辅助层](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_ctrl.c) | 设备初始化顺序、轮询边界和总线能力检查 | 驱动解释每个动作对应的寄存器语义 |

核心没有可写的全局状态，不依赖堆、线程或文件系统。[运行上下文 `br_run`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/internal.h) 仅在一次调用内有效。并行实例必须隔离工作区、报告和 HAL 私有状态，同一物理外设还需要平台保证独占。

## 2. 从复位到移交

### 平台准备与来源选择

[`prepare()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c#L80) 调用 `snapshot_and_clear`，一次性取得可信策略、启动引脚和请求，然后检查 RAM 窗口、单次等待预算与安全策略。只有锁相环超时才进入重试。常规尝试耗尽后，若时钟补丁可用，执行补丁并再尝试一次。仍超时时，只有 `safe_sources` 中明确允许的来源可在参考时钟下运行。随后处理 MMU 补丁和 `platform_ready`。

有效的模式请求优先于启动引脚。请求低字节是模式，高字节是反码，枚举越界或校验失败时按引脚选择。镜像请求只参与首选来源的 A/B 选槽，不随回退传给别的介质。

| 首选来源 | 允许的尝试顺序 |
|---|---|
| SPI Flash、eMMC 用户区、eMMC 引导分区之一 | 所选来源 → SD → USB |
| SD | SD → USB |
| UART 或 USB | 仅所选接口 |

参考时钟下跳过某个来源不会改变其余来源的顺序，也不会把回退 SD 变成首选 SD。使用 [`br_ctrl_init()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_ctrl.c#L14) 时，首选 SD 在预算内等待插卡，回退 SD 只检查一次。探测同时受时钟差和轮询次数限制。单个阻塞的 HAL 回调仍须自行保证退出。

### 可选的 SPI NOR 路径

`br_hal.open` 填写 [`br_port`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_boot.h)。SPI 驱动可返回有效期至 `close` 的 [`br_flash_ops`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_flash.h) 指针。该接口的回调共用 `probe.ctx`，BI、镜像头和载荷仍由 `media.read` 读取。非 SPI 端口提供 `flash` 会触发 `BR_ERR_POLICY`。

| 端口 | 读取 BI 和镜像头之前 | 镜像宏执行后 |
|---|---|---|
| SPI，`port.flash` 非空 | 发现器件能力，为整个介质窗口确定基础读命令 | 采样请求，生成读计划，逐档调用 `apply` |
| SPI，`port.flash` 为空，或其他本地存储 | 沿用 `open` 和端口补丁建立的状态 | 沿用 `switch_bus`，每个进入载荷阶段的镜像调用一次 |
| UART、USB | 建立下载会话，直接读取单镜像头 | 继续按块下载，不调用本地总线切换接口 |

**先确定地址宽度，再读取 BI。** [`discover()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c#L165) 在端口后置补丁之后调用 [`br_flash_discover()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_sfdp.c#L160)。有 SFDP 时解析基本参数表和可选的四字节指令表，核对匹配器件表的容量。缺少 SFDP 时按完整 ID 依次查板级表和内置表，均未命中时只允许三字节单线读。已识别的 SFDP 出现截断、格式错误或读取故障时直接返回错误。

基础读按 `media.capacity` 覆盖的整个窗口规划。若窗口超过 16 MiB，或双方没有共用的三字节寻址方式，就必须支持专用四字节单线命令 `13h`，否则终止，避免高地址回绕。`open` 已建立的 `03h` 基础模式只有在需要四字节寻址或降低初始频率时才重新配置。

**每个镜像单独确定载荷读速率。** 镜像宏执行后，[`payload()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_image.c#L27) 通过 `request` 采样授权范围内的请求，调用 [`br_flash_negotiate()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_flash.c#L19)。协议取交集，速率取各方上限中的最小值。四线读还要求可信的器件频率上限、匹配的指令、模式周期与等待周期，以及平台可执行的 QE 策略。优先选择 `1-4-4`，不满足条件时再评估 `1-1-4`。同一计划最多尝试所选协议的最高允许速率、仍快于基础读的半速和 `1-1-1` 基础读。参考时钟下，或载荷既无摘要也无签名验证时，只生成基础读。详见 [SPI NOR 发现与读协议协商](/2026/12/16/sylicboot-flash-negotiation/)。

### 两层快照与同槽传输恢复

以下示例中，A 的载荷确实已损坏。两次高速读取和一次基础读取都出现摘要不匹配。核心保留已打开的端口，恢复槽状态后转入 B。

![启动重试与两层现场恢复](sylicboot-architecture/architecture-2.svg)

<details><summary>查看 Mermaid 源码</summary>

```mermaid
sequenceDiagram
    participant B as br_boot
    participant H as 平台 HAL
    participant S as br_ab_select
    participant I as br_try_image
    B->>H: save(false) 保存端口外层状态
    B->>H: 前置补丁、open、后置补丁
    B->>H: 读取 ID 和 SFDP，按需配置基础读
    B->>S: 读取并选举 BI
    S-->>B: 槽顺序 A、B
    B->>H: save(true) 保存槽内层状态
    B->>H: set_current(A)
    B->>I: 加载 A
    I->>H: 读取并检查头部，执行 A 的镜像宏
    I->>H: request 采样一次
    loop 最高速、半速
        I->>H: apply、读取载荷、检查摘要
        H-->>I: 摘要不匹配
        I->>I: 清除损坏标志，清零本次载荷
        I->>H: br_flash_ops.restore 恢复基础模式
        H-->>I: OK，允许下一档
    end
    I->>H: apply 基础档、读取载荷、检查摘要
    H-->>I: 摘要仍不匹配
    I-->>B: CORRUPT 且 damaged 为真
    B->>B: 清零头部与载荷暂存区
    B->>H: br_hal.restore(true) 恢复槽快照
    B->>H: set_current(B)
    B->>I: 加载 B，按 B 的请求重新协商
    I-->>B: 返回成功，记录地址与长度
    B->>H: close
    B->>H: handoff
```

</details>

- **外层快照**由 [`attempt()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c#L184) 在前置补丁之前保存。换源时关闭已打开的会话和端口、清空工作区，再调用 `br_hal.restore(..., false)`。若 `open` 自身失败，驱动负责撤销已完成的部分初始化，核心不会对它再调用 `close`。
- **内层快照**由 [`choose()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c#L136) 在 BI 选举成功后保存。换槽时 `br_hal.restore(..., true)` 撤销当前槽的可逆变化，保留已打开的端口、端口补丁以及读取 BI 时的基础寻址方式。每个槽最多进入一次，B 可复用已发现的器件能力。
- **同槽传输恢复**只调用 `br_flash_ops.restore(probe.ctx)`，无需再保存快照。驱动必须撤销部分生效的配置，将控制器和器件恢复到一致的基础读状态。核心保留头部和已执行的镜像宏，只重试载荷传输与可选的摘要比较。只有恢复成功才进入下一档。任何一层恢复失败均终止启动。
- **成功路径**关闭会话和端口后移交，不执行恢复。最终停止也不保证回放快照，平台的 `halt` 负责使硬件进入安全状态。不得授权需要靠快照撤销的不可逆操作。

## 3. 数据流与内存边界

存储和主机下载共用 [`fetch()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_image.c#L5)。本地端口提供按介质偏移取数的 `read`，下载端口通过 [`br_dl_read()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_download.c#L158) 按文件偏移取数。下载端每块最多 256 字节，校验覆盖请求偏移和返回数据。块读取失败时，之前的块可能已经写入暂存区，调用方必须弃用整次结果。

![镜像读取和内存数据流](sylicboot-architecture/architecture-3.svg)

<details><summary>查看 Mermaid 源码</summary>

```mermaid
flowchart TD
    Local["存储介质 read"] --> Fetch["fetch 按偏移读取"]
    Host["UART / USB 分块校验"] --> Fetch
    Fetch --> Head["header<br/>前 8 字节及剩余头部"]
    Head --> Bounds["检查槽边界、格式、加载窗口和入口"]
    Bounds --> AuthH["按策略校验头摘要、头签名与版本下限"]
    AuthH --> VM["执行镜像宏"]
    VM --> Path{"端口路径"}
    Path -->|SPI 已启用协商| Plan["采样请求并生成计划"]
    Plan --> Apply["apply 当前档"]
    Path -->|其余存储| Switch["switch_bus"]
    Path -->|UART 或 USB| Data["读取载荷到 stage"]
    Switch --> Data
    Apply --> Data
    Fetch -.-> Data
    Data --> Hash["按策略比较载荷摘要"]
    Apply -->|配置 IO 或超时| Retry{"SPI 协商且还有下一档？"}
    Data -->|读取 IO 或超时| Retry
    Hash -->|实际不匹配| Retry
    Retry -->|否| Exit["返回镜像或来源层判定"]
    Retry -->|是| Clean["清零本次载荷并恢复 SPI 基础模式"]
    Clean -->|恢复成功| Next["推进一档"]
    Next --> Apply
    Clean -->|恢复失败| Stop["返回 STATE，关闭端口并停机"]
    Hash -->|引擎报错| Exit
    Hash -->|匹配或无摘要| AuthP["按策略验证载荷签名"]
    AuthP --> Plain["加密时原地解密"]
    Plain --> Wait["等待目标 RAM 就绪"]
    Wait --> Close["关闭会话与端口"]
    Close --> Jump["handoff 搬入目标区并转移控制"]
```

</details>

[`br_try_image()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_image.c#L83) 先将前 8 字节读入 `header`，取得总长后只读余下部分。镜像地址参与整数范围检查，核心不把这些地址转换为宿主指针。所有偏移与长度以字节计，宏内部按各指令定义解释数量。图中只展开载荷重读的异常分支，其他失败出口见第 4 节。

| 对象 | 容量与有效期 | 约束 |
|---|---|---|
| `br_workspace.header` | 调用方保留 4416 字节 | 固定前缀 104 字节，宏区 4 至 4096 字节，其后是可选摘要与签名。解析后不得被 DMA 或宏改写。 |
| `br_workspace.stage` | 至少容纳完整载荷，容量由调用方指定 | 可写、不可执行、在外部 RAM 就绪前可用。与头部、栈、报告及目标区分开。 |
| 目标 RAM | 由可信策略的 `ram_start` 和 `ram_size` 限定 | 载荷整体必须落在窗口内，加载地址和入口均按 4 字节对齐，入口处至少剩余一个完整指令字。 |
| `br_dl.frame` | 会话私有，12 字节帧头加 256 字节数据 | 收发回调返回时不得继续异步改写。发生错误时由适配器重新同步帧边界。 |
| `br_report` | 调用方持有，下一次有效调用重新初始化 | 保留最近 64 个事件、启动来源、实际槽和计划等信息。成功启动双镜像后才可将计划用于健康提交。 |

摘要标志独立控制头部和载荷检查。是否必须验签由可信设备策略决定。安全模式下，认证回调必须验证外部信任根，并区分头和载荷的签名域。载荷签名同时绑定头部与存储中的载荷字节。版本下限在头部认证通过后检查。加密镜像先验证密文，再解密。非安全模式不提供签名保证，核心拒绝在这种模式下配置非零版本下限。详见[镜像格式与移植说明](/2026/12/16/sylicboot-board-porting/)和[密码回调测试](/2026/12/16/sylicboot-crypto/)。

SPI 同槽重读前，核心清零 `stage` 中本次载荷长度覆盖的区域，保留 `header`。换槽或换源恢复快照前、模拟移交成功返回后和进入停机回调前，核心清零整个头部与载荷暂存区。无效入参会提前返回。真板移交成功后不再返回，平台必须在移交内部处理暂存区清理、缓存一致性、屏障和跳转。清零工作区不会自动清理栈、DMA 描述符或 HAL 私有缓冲区。

## 4. 状态生命周期与失败决策

### 双镜像的三种状态

| 状态 | 写入者 | 失效或改变时机 |
|---|---|---|
| `selected` | 应用侧健康提交 | 介质上的持久默认值。写入待试镜像时保持不变。 |
| `image_request` | 应用侧根据升级动作设置 | 通过热复位保留，下一次平台快照时消费，冷复位清除。 |
| `current` | 启动核心调用 `set_current` | 每次准备尝试镜像时更新，包括第一次失败后选择第二槽。它不证明系统已健康启动。 |

[`br_ab_stage()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_ab.c#L186) 将已授权的新镜像写入非当前槽，读回核对后发布新一代 BI，保留默认选择并请求热复位。试运行的系统调用 [`br_ab_confirm()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_ab.c#L214)，将本轮计划、实际槽和健康结果一起提交。失败时申请冷复位，成功时才改变默认选择。平台须将计划及实际槽传递给后续软件，处理复位请求，并单独管理可信版本下限。

两份 BI 要占用独立的擦除单元。发布时先写数据并验证，再写提交字。最后一次应答丢失时，写入可能已生效，必须重新选举。CRC 可以发现意外损坏，无法认证更新来源。完整存储约束见 [A/B 机制](/2026/12/16/sylicboot-ab-recovery/)。

### 失败时如何选择下一步

| 观察到的结果 | 核心动作 |
|---|---|
| 两份 BI 都无效，读取本身成功 | 在平台指定的单镜像位置继续检查。BI 读取故障不会被解释为无记录。 |
| SPI 载荷还有下一档，`apply` 或读取返回 `IO`、`TIMEOUT`，或载荷摘要计算成功但不匹配 | 清除 `damaged`，擦除本次载荷，恢复 SPI 基础模式。仅恢复成功才能降档。 |
| SPI 恢复失败 | 记录 `BR_FLASH_RECOVER` 与驱动错误，返回 `BR_ERR_STATE`，关闭端口并停机，不换槽、不换源。 |
| 镜像结构损坏、头摘要不匹配，或最后一档载荷摘要不匹配 | 设置 `damaged`。有未试槽时恢复内层再试，否则结束本来源。 |
| 存储读取失败且无可用重读档、摘要引擎报错或传输 CRC 错误 | 不置 `damaged`。摘要引擎报错不触发 SPI 降速。下载模块可按预算重发，返回到来源层后按错误码决定是否换源。 |
| 来源尝试返回 `IO`、`TIMEOUT`、`EMPTY` 或 `CORRUPT` | 若还有来源，恢复外层后继续。最后一个来源为空时保留此前最近一次非空错误。 |
| 认证失败、版本过低、解密失败 | 返回 `SECURITY`，停止启动，不换槽、不换源。 |
| 宏执行错误、地址策略不满足、快照或恢复失败 | 终止。宏解释器返回的错误记入事件，镜像宏安全错误保留为 `SECURITY`，其他镜像宏错误归为 `POLICY`。 |
| 关闭失败或移交异常返回 | 关闭失败禁止移交，通常返回 `STATE`，已有的 `SECURITY` 或 `POLICY` 优先。移交错误直接停止。 |

[`br_emit()`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c#L31) 同步发布事件。读取时用全局事件序号调用 `br_event_at`，已经被覆盖的序号返回空指针。定位失败时，从首次异常向后追踪恢复过程、`CLOSE` 与最终出口。`FALLBACK` 和 `RESTORE` 对应换槽或换源，`FLASH_RECOVER` 只记录 SPI 同槽传输恢复。

SPI 协商路径中，`DISCOVER` 标记器件探测，`NEGOTIATE` 标记本槽载荷协商。只有这条路径的 `BUS` 事件带有 `spi_protocol` 和 `spi_hz`。它们记录尝试的配置，`BUS OK` 在 `apply` 之前发出，需结合后续失败事件或 `READ` 判断是否生效。`br_report.flash_device` 保留发现结果，`flash_last` 保留最近一次请求的载荷配置。`flash_attempts` 累计所有槽的载荷配置尝试，不计 BI 之前的基础读配置。`flash_retries` 只在传输恢复成功后递增。

## 5. HAL 移植与验证

从 [`br_hal`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_boot.h) 和 [`br_workspace`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_boot.h) 开始。复位代码须先建立有效栈和 C 数据环境。调用者还需处理无效入参导致的 `BR_ERR_INVALID`，此时核心可能尚未调用 `halt`。

1. **平台策略**。接入 `snapshot_and_clear`、`pll`、`platform_ready`。根据阶段提供可选补丁。用独立的 `otp_ops` 与 `image_ops` 限制权限。宏执行前检查全部指令，实际访问前再授权，操作时限由回调保证。见[宏接口](/2026/12/16/sylicboot-macro/)。
2. **介质与会话**。实现两层 `save/restore` 和端口生命周期。可在 `open` 中复用 [控制器时序](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_ctrl.h)。`br_boot` 仍检查 `switch_bus` 非空，传统存储路径由它核对总线能力。存储短读必须报错。下载接口按[完整帧契约](/2026/12/16/sylicboot-download/)实现，需保证启动有界时禁用无限重试。
3. **可选 SPI NOR 接口**。启用协商时实现 `read_id`、`request`、`apply` 和 `restore`，支持 SFDP 时还应提供 `read_sfdp`。按平台核准的方式设置并读回 QE，区分模式位和等待周期。`close` 或槽快照恢复负责收尾，不能假设最后一次 `apply` 后必然调用传输恢复。
4. **验证与移交**。分别接入摘要、信任根及认证、解密、内存就绪、关闭和移交。禁用未验证的参考时钟通路。板级验证需覆盖 DMA 隔离、缓存维护、DDR 时序、跳转及停机行为。

在仓库根目录运行 `python -X utf8 tools/run.py --crypto off` 可执行基础主机回归。具备密码库时改用 `--crypto on`。可用[回放程序](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/examples/replay.c) 对照三条路径。`flash` 先模拟 80 MHz 读取超时，再模拟 40 MHz 读出的数据与摘要不符，最终用 8 MHz 单线读成功移交 A。此时有两次 `FLASH_RECOVER`、零次快照恢复，镜像宏只运行一次。`fallback` 应恢复内层并移交 B，`tamper` 应终止且移交次数为零。

| 架构约束 | 可执行用例 |
|---|---|
| 检查与移交顺序、请求只消费一次 | [BOOT-03～05](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L89) |
| 损坏、介质 I/O、验签错误的分流 | [BOOT-07～13](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L130)、[BOOT-31](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L331) |
| 加载地址、入口、格式和宏权限 | [BOOT-15～17](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L191)、[MAC-07～11](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_macro.c#L150) |
| 跨复位提交、逐字节断电与陈旧计划 | [BOOT-30](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L312)、[AB-10～13](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_ab.c#L232) |
| 两层快照、BI 读失败与关闭异常 | [BOOT-32～35](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L339) |
| 控制器等待、时钟回绕与总线能力 | [BOOT-37～42](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L376) |
| 参数表解析、器件表兜底与发现错误 | [FLASH-01～12](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_flash.c#L90) |
| 协议交集、频率上限、QE、时序与寻址边界 | [FLASH-13～24](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_flash.c#L315) |
| 初始读取、换器件、请求限速与同槽降档 | [BOOT-43～47](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L435) |
| 持续损坏后切槽、配置失败、QE 检查与恢复失败 | [BOOT-48～51](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L500) |
| 认证与摘要引擎错误、基础读、探测失败与四字节命令 | [BOOT-52～56](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c#L542) |
| 下载重试、迟到帧与真实算法回调 | [DL-02～12](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_download.c#L236)、[CR-01～08](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tools/crypto_test.py#L135) |

[主机 Mock](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/mock/br_mock.c) 验证编排、数据和错误出口，基础摘要与解密替身不提供实际密码保护。可选密码套件通过主机库验证算法与接口。以上测试不覆盖目标板复位向量、片上密钥保护、真实介质掉电特性及硬件执行时限。交叉链接成功也不能替代上板启动验证。

---

[原文与代码 · kindresy/SylicBoot](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/docs/architecture.md) · [返回 SylicBoot 文档导航](/2026/12/16/sylicboot-guide/)
