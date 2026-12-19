---
title: "SPI NOR 发现与读协议协商"
date: 2026-12-16 10:52:00
categories: [嵌入式开发, 处理器架构, BootROM]
tags: [bootrom, sylicboot, code-analysis, spi, sfdp]
permalink: 2026/12/16/sylicboot-flash-negotiation/
---

SylicBoot 先确认“这颗器件声明了哪些读方式”，再回答“板上的控制器这次可以怎样读”。例如，器件与控制器都能四线读，但板级没有授权该器件的 QE 设置方法，启动程序仍会选择单线读取。另一个容易混淆的情况是四字节寻址。即使最后退到单线，如果访问窗口跨过 16 MiB，也要保留四字节地址。

## 接口与数据来源

- [br_flash_discover](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_sfdp.c) 借助低速单线回调获取 JEDEC ID 和 SFDP 参数，输出 `br_flash_device`。回调负责在时限内读满请求，短读和超时应报告错误。
- [br_flash_negotiate](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_flash.c) 接收设备、硬件限制、镜像请求、访问窗口上界与时钟状态，输出 `br_flash_plan`。函数不操作控制器。只有返回 `BR_OK` 时才可使用计划。
- [br_flash.h](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_flash.h) 中的 `apply` 负责配置并验证器件和控制器，`restore` 负责恢复现场。以下单元测试只检查发现与决策，实际应用、失败后的恢复和移交由启动链集成测试验证。

### 发现阶段

JEDEC ID 按厂商字节在高位的顺序组成 24 位值。若平台没有提供 SFDP 读取回调、器件不支持 SFDP 或签名不匹配，依次尝试平台器件表和内置表。无匹配时给出 BASIC 配置，仅允许三字节地址和单线读取。此时 `capacity = 0` 表示未知，实际读取仍受平台提供的介质窗口限制。

总线读错或超时会向上传递。已识别为 SFDP 后，参数结构损坏或容量与匹配表项冲突也会报告错误。这样可以区分“器件没有参数表”和“本次读取不可信”。SFDP 提供协议及时序信息，最高可用频率需要平台确认。有效表项与平台提供的非零上限并存时，采用较低值。

### 读计划

协议名中的三个数字分别表示命令、地址和数据阶段使用的线数。下表列出本实现支持的 SDR 读操作。四字节读需要相应的专用命令支持。

|协议|三字节地址|四字节地址|相位要求|
|---|---|---|---|
|1-1-1|0x03|0x13|无模式和等待周期|
|1-1-4|0x6B|0x6C|地址单线，数据四线，无模式周期|
|1-4-4|0xEB|0xEC|地址和数据四线，支持 0、1、2 个模式周期|

访问窗口使用独占上界。访问 `[0, 0x01000000)` 的最后地址是 `0x00ffffff`，三字节可以覆盖。上界再增加一个字节，就必须支持四字节读取。仅有四线专用命令且没有单线 0x13 时，无法构成完整回退路径。

候选协议需同时满足器件、控制器、板级和镜像四方限制。所有参与方都必须允许 1-1-1。四线还需检查 QE 要求、操作码、模式与等待周期。QE 的实现方法由 QER 描述。QER 为 0 不需要额外授权，1 至 5 分别检查 `qer_mask` 对应位，未知或保留值关闭四线候选。模式周期传输模式位，等待周期只计时。一个四线模式周期取 `mode_value` 的低四位，两个周期取完整字节。

可行时优先 1-4-4，其次 1-1-4。高速上限取设备、控制器、板级和镜像上限的最小值。兼容频率还受 `compat_hz` 限制。设备没有受信的最高频率、处于参考时钟模式，或提速没有收益时，只生成单线计划。

例如测试中使用器件 80 MHz、控制器 96 MHz、板级 90 MHz、镜像 88 MHz 和兼容频率 8 MHz。当 1-4-4 合规时，计划依次为 1-4-4 的 80 MHz、同协议的 40 MHz 和 1-1-1 的 8 MHz。若最高频率降到 16 MHz，半速已等于兼容频率，计划只保留两项。这些数值是测试输入，不能替代具体板卡的时序验证。

## 独立单元测试

[测试程序](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_flash.c) 直接构造小端字节数组，分别驱动发现和协商函数。发现用例不依赖镜像制作工具，协商用例直接输入器件能力，便于判断错误出在参数解析还是计划生成。以下命令在仓库根目录执行。

```sh
mkdir -p build
cc -std=c11 -Wall -Wextra -Werror -pedantic -Iinclude src/br_sfdp.c src/br_flash.c tests/test_flash.c -o build/test_flash
./build/test_flash
```

Windows PowerShell 可在同一目录使用 Zig。

```powershell
New-Item -ItemType Directory -Force build | Out-Null
zig cc -std=c11 -Wall -Wextra -Werror -pedantic -Iinclude src/br_sfdp.c src/br_flash.c tests/test_flash.c -o build/test_flash.exe
if ($LASTEXITCODE -ne 0) { throw "Build failed" }
.\build\test_flash.exe
```

下表按用例编号计数。一个编号内的多组输入均需满足判据。执行结果请查看当前构建的回归报告。

|编号|输入或操作|通过判据|
|---|---|---|
|FLASH-01|非连续参数表、跨 64 KiB 指针和多个基本参数表|读对三字节 ID、32 MiB 容量、四线读相位及四字节命令，保留指针高位，选较新版本，拒绝同版本等长的歧义指针|
|FLASH-02|指数形式容量，未标定频率，超出可表示容量的指数|有效容量换算为字节，非整字节拒绝，无额外频率授权，超限返回 LIMIT|
|FLASH-03|遍历 QER 0–7，旧版短表和错误的四线操作码|支持的 QER 正确解码，其余标为未知，不合规操作码不进入协议集合|
|FLASH-04|仅声明一张表、四字节指令表只含部分命令、缺少 0x13|不采信未声明的表，区分三字节可用和仅有四字节时的策略失败|
|FLASH-05|非法版本、过短、错位、重叠或超出 24 位地址范围的表、保留地址编码|格式错误被拒绝，错位指针不越界读取|
|FLASH-06|ID 读取超时、厂商字节为零或全一、全部为零或全一|在获取 SFDP 之前停止，无额外访问|
|FLASH-07|已知 ID，SFDP 读取超时、I/O 失败、介质提前结束|传递总线错误，签名有效后遇到 EMPTY 返回 CORRUPT，不回退表项|
|FLASH-08|两种已知 ID，器件声明不提供 SFDP|内置表分别给出 8 和 16 MiB，读协议、等待周期、QE 和频率一致|
|FLASH-09|平台表与内置表同时匹配，无 SFDP 回调或签名不匹配|采用平台表的频率上限|
|FLASH-10|表项与有效 SFDP 容量冲突，再修正并改变受信频率|冲突返回 CORRUPT，匹配后按 SFDP 取协议并选择较低的受信频率|
|FLASH-11|未知 ID，缺少 SFDP 签名|仅开放 BASIC 单线三字节配置，容量保留未知|
|FLASH-12|空探测参数、空输出、缺少 ID 回调、表指针与计数不一致、表项零容量或缺少单线协议|返回 INVALID|
|FLASH-13|全部能力开放且窗口恰好 16 MiB|获得三字节 1-4-4、高速同协议半速、单线兼容三项计划|
|FLASH-14|遍历器件、控制器、板级和镜像共 256 组合法掩码|每组均使用四方交集内的最高优先级协议|
|FLASH-15|分别限制四个频率来源，覆盖奇数频率和半速边界|各项不超过最小上限，半速向下取整，无收益时省略|
|FLASH-16|参考时钟、未标定频率或高速等于兼容频率|只保留单线读取|
|FLASH-17|逐一尝试 256 种 QER 值，分别禁止和全部允许|QER 为零可直接选四线，1–5 受授权控制，其他值保留单线|
|FLASH-18|模式周期与等待周期的独立上限、单周期模式字|受限时依次改用 1-1-4 或单线，单模式周期仅取低四位|
|FLASH-19|操作码与相位不符、模式过长、等待周期 31 和 32|跳过不可表达的候选，允许合法上限|
|FLASH-20|窗口比 16 MiB 多一个字节，四字节指令能力逐步减少|按能力选 0xEC、0x6C、0x13，各次尝试均保留四字节寻址|
|FLASH-21|无四字节单线命令、主从地址宽度互斥、仅支持四字节|拒绝不完整回退路径和不匹配的宽度，支持小窗口四字节读|
|FLASH-22|零长度、越容量和 BASIC 设备的边界窗口|仅允许合法窗口，未知容量设备不能跨越三字节边界|
|FLASH-23|逐个参与方移除单线能力或加入未定义协议位|返回 POLICY|
|FLASH-24|空指针、控制器或板级频率为零、兼容或请求频率为零|参数错误返回 INVALID，必需频率为零返回 POLICY|

---

[原文与代码 · kindresy/SylicBoot](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/docs/flash.md) · [返回 SylicBoot 文档导航](/2026/12/16/sylicboot-guide/)
