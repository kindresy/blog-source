---
title: "SPI NOR 器件发现与 SFDP 解析"
date: 2026-12-16 10:53:00
categories: [嵌入式开发, 处理器架构, BootROM]
tags: [bootrom, sylicboot, code-analysis, spi, sfdp]
permalink: 2026/12/16/sylicboot-flash-sfdp/
---

启动时先用低速单线读出器件能力，再决定是否提速。[`br_flash_discover`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_sfdp.c) 只调用读回调，成功时一次性写出 [`br_flash_device`](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_flash.h)。[协议协商](/2026/12/16/sylicboot-flash-negotiation/) 还要检查访问窗口、控制器、板级布线和镜像请求。发现阶段不写寄存器、不切时钟，也不改变芯片的地址模式。

## 读接口与回退

HAL 先把器件恢复到已知的 1-1-1 SDR 状态。三个数字依次表示命令、地址和数据阶段的线数。

- 必需的 `read_id` 返回 `9Fh` 后的三个原始字节，厂商字节在前。例如 `EF 40 18` 对应 `0xEF4018`。厂商字节为 `00h` 或 `FFh` 时按通信故障处理。
- 可选的 `read_sfdp` 在独立的 SFDP 地址空间按字节偏移读取。普通 SPI 事务使用 `5Ah`、三字节地址和八个等待周期。每次回调须设超时，读满指定长度才可返回 `BR_OK`。不得用填零、重复数据或地址回卷掩盖短读。参见 [Linux 的 SFDP 读取约定](https://github.com/torvalds/linux/blob/v6.18/drivers/mtd/spi-nor/sfdp.c#L150-L190)。

| 观察结果 | 处理 |
|---|---|
| 找到签名和可用的基本参数表 | 返回 `BR_FLASH_SFDP`。按实际表项决定协议与地址，缺失的 QE 等字段保持未知。若与同 ID 表项的容量冲突，返回 `BR_ERR_CORRUPT`。 |
| 无回调、首次读签名返回 `BR_ERR_EMPTY` 或签名不匹配 | 按完整 ID 先查板级表，再查内置表。命中返回 `BR_FLASH_TABLE`。 |
| 上述回退均未命中 | 返回 `BR_FLASH_BASIC`。容量未知，只有三字节单线读。实际有效窗口由板级限定，最多 16 MiB。 |
| 签名后返回 `BR_ERR_EMPTY`、目录损坏或表结构矛盾 | 返回 `BR_ERR_CORRUPT`，停止发现。 |
| HAL 报 I/O 错误或超时 | 原样返回错误，禁止用静态表掩盖。 |

SFDP 路径的 `max_hz` 来自匹配表项，若另有非零 `sfdp_max_hz` 则取较小值。未匹配表项时直接用 `sfdp_max_hz`。静态回退只使用表中上限。上限为零时仅允许单线。**支持某个读命令不能证明它在特定板卡上能跑到某个频率。**

## 字段与边界

[JESD216B 第 6 章](https://store.accuristech.com/products/preview/1880822) 区分 SFDP 头、参数头、基本参数表 BFPT 和四字节地址指令表 4BAIT。[Microchip 的公开字节表](https://onlinedocs.microchip.com/oxy/GUID-C89AD232-04D9-4C1A-A637-CC313A2EEB17-en-US-2/GUID-B8298872-9EBB-41DE-B1B5-0808E78F2BFB.html) 可用于逐偏移核对。

1. 识别 `53 46 44 50`，接受主版本 1 且访问协议字节为 `FFh` 的头。顺序读取 `NPH + 1` 个八字节参数头，最多 256 个。首项必须是主版本 1 的 `FF00h`。后续不认识的表或主版本跳过。
2. 参数头的长度单位是四字节，指针是 **24 位小端字节偏移**。BFPT 至少 9 个 DWORD，`FF84h` 的 4BAIT 至少 2 个。已识别的表须四字节对齐，避开目录，末端不得越过 24 位空间。相同类型优先选较高次版本，再选较长表。同优先级指向不同位置时拒绝歧义。选中的两张表不得重叠。
3. 仅读取选中表的正文，按声明长度读完。BFPT 保留前 64 字节，4BAIT 保留前 8 字节，扩展尾部分块读取。没有堆分配，单次回调最多 64 字节。最坏情况下读取 SFDP 头 8 字节、目录 2048 字节和两张各 1020 字节的表，共 4096 字节，至多调用 `read_sfdp` 322 次。HAL 若把无效地址模拟为可读字节，软件无法普遍识别这类硬件回卷。

以下 DWORD 从 1 编号，按小端还原。字段可对照 Linux 的 [BFPT 结构与 QER](https://github.com/torvalds/linux/blob/v6.18/drivers/mtd/spi-nor/sfdp.h#L26-L86)、[读协议映射](https://github.com/torvalds/linux/blob/v6.18/drivers/mtd/spi-nor/sfdp.c#L218-L266)、[4BAIT 读能力位](https://github.com/torvalds/linux/blob/v6.18/drivers/mtd/spi-nor/sfdp.c#L898-L921) 和 [四字节命令定义](https://github.com/torvalds/linux/blob/v6.18/include/linux/mtd/spi-nor.h#L49-L56)。

| 字段 | 解释与实现限制 |
|---|---|
| BFPT DW1[18:17] | 0 仅三字节，1 三或四字节，2 仅四字节，3 无效。 |
| BFPT DW2 | 最高位为 0 时容量为 `(DW2 + 1) / 8` 字节，须整除。最高位为 1 时低 31 位给出指数 n，容量为 `2^(n-3)` 字节。n 小于 3 无效，大于 34 超出 32 位字节计数，返回 `BR_ERR_LIMIT`。 |
| BFPT DW1[22] 与 DW3[31:16] | 1-1-4 候选仅接受 `6Bh`。 |
| BFPT DW1[21] 与 DW3[15:0] | 1-4-4 候选仅接受 `EBh`。两种读法都从各自半字的 [15:8] 取命令、[7:5] 取模式周期、[4:0] 取等待周期。 |
| BFPT DW15[22:20] | BFPT 次版本至少 5 且长度至少 16 个 DWORD 时取 QER。0 表示无需 QE，1 至 5 保留原编码交给板级授权。缺字段或编码 6、7 均置 `BR_QE_UNKNOWN`，禁止四线。 |
| 4BAIT DW1[0, 4, 5] | 分别表示专用 `13h`、`6Ch`、`ECh`。四字节需 BFPT 允许且有单线 `13h`，四线还需相应 BFPT 协议。只支持四字节且没有可用单线命令时返回 `BR_ERR_POLICY`。 |

QER 描述实现 QE 的方法，不能说明当前 QE 已经置位。部分新版器件采用 [JESD216F 定义的编码 6](https://github.com/torvalds/linux/blob/master/drivers/mtd/spi-nor/sfdp.h#L79-L94)，当前接口未启用该方法。HAL 仅应授权能够保留其他状态位、验证切换并可靠恢复的操作。没有 4BAIT 时不会根据容量推测四字节命令，也不会进入全局 EN4B 模式。

## 从字节流核对结果

[FLASH-01](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_flash.c) 的合成样例使用 ID `42 A2 19`。下表只列参与解析的字节，未列出的空间填零，缓冲区共 256 字节。

| 偏移 | 字节（十六进制） | 解析结果 |
|---|---|---|
| `00h` | `53 46 44 50 06 01 01 FF` | 版本 1.6，两个参数头 |
| `08h` | `00 06 01 10 40 00 00 FF` | BFPT 在 `40h`，64 字节 |
| `10h` | `84 00 01 02 90 00 00 FF` | 4BAIT 在 `90h`，8 字节 |
| `40h` | `00 00 62 00 FF FF FF 0F` | 支持两种地址宽度和两种四线协议，容量为 268435456 位，即 32 MiB |
| `48h` | `44 EB 08 6B` | `EBh` 有 2 个模式周期、4 个等待周期。`6Bh` 有 0 个模式周期、8 个等待周期。 |
| `78h` | `00 00 20 00` | QER 为 2，QE 在 SR1 的 bit 6 |
| `90h` | `31 00 00 00 00 00 00 00` | 四字节读可用 `13h`、`6Ch`、`ECh` |

对 `EBh`，两个模式周期需要在四根线上送出共八位板级指定的模式值，之后才等待四个周期。把六个周期全部当作空等可能改变连续读状态。若板级未授权 QER 2，即使这三条四字节命令都存在，跨 16 MiB 的窗口仍只会选 `13h`。相关用例见 [FLASH-17、18、20、21](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_flash.c)。

## 静态表与板级适配

| 完整 ID | 数据手册依据 | 字节容量 |
|---|---|---|
| `EF 40 17` | [Winbond W25Q64JV-IQ/JQ，Rev K](https://media.digikey.com/pdf/Data%20Sheets/Winbond%20PDFs/W25Q64JV_RevK_3-10-21.pdf) | 8 MiB |
| `EF 40 18` | [Winbond W25Q128JV-IN/IQ/JQ，Rev M](https://mm.digikey.com/Volume0/opasdata/d220001/medias/docus/7161/256_W25Q128JV.pdf) | 16 MiB |

两份手册的 §8.1.1 列出 ID，§8.2.9 描述 `6Bh`，§8.1.2 注 4 和 §8.2.5 说明兼容的双字节状态寄存器写法。内置表只开放三字节单线读和 `6Bh` 的 1-1-4 读，后者等待八个周期，无模式位，按 QER 5 描述可用的兼容方法。50 MHz 是本项目选取的保守上限，实板仍须验证信号完整性与时序裕量。

三个 ID 字节未必唯一标识料号和修订版。板级应按装配清单核对，必要时用 `probe.table` 和 `table_count` 提供覆盖项。第一条完整匹配项生效，须明确容量、单线协议、地址能力和四线配置。未验证四线时将 `board_protocols` 限为 `BR_F111`。发现与协商的本地测试只检查字节解析和候选配置，无法证明实际芯片、引脚或时钟可用。

---

[原文与代码 · kindresy/SylicBoot](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/docs/flash-sfdp.md) · [返回 SylicBoot 文档导航](/2026/12/16/sylicboot-guide/)
