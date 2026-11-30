---
title: "同一笔中断，Arm GIC 和 RISC-V AIA 各自怎么送？"
date: 2026-11-30
description: "把 UART 的一根线和网卡的一笔 MSI 放到两种架构里，沿编号、路由、领取和收尾逐项对照，再看多队列与虚拟机带来的取舍。"
categories: ["嵌入式开发", "处理器架构"]
tags: ["arm", "risc-v", "gic", "aia", "interrupts", "tutorial"]
permalink: "2026/11/30/arm-gic-vs-riscv-aia/"
toc: true
max_depth: 3
---

还是那颗 UART。接收 FIFO 的门限设为一个字节，收到字符 `A`（`0x41`），中断线拉高。在 Arm 板上，我们把这根线的中断交给 **PE B**，换到 RISC-V 板上，就交给 **hart B**。Arm 处理程序最后读到 **40**，RISC-V 处理程序最后读到 **42**。两个数字都足以让驱动找到 UART，可它们一路上是怎样来的？

两篇入门分别讲了从异常入口走到设备驱动的过程。这里把两条路径摆在同一张纸上。Arm 侧用支持亲和性路由的 GICv3、非安全 Group 1 IRQ。RISC-V 侧先用 APLIC 的 MSI 模式，接收方是 hart B 的 S 态 IMSIC。B 只是例子里选中的接收者。RISC-V 的 hart 指一条硬件线程，同一颗物理核心可以提供多个 hart。[Arm GIC 中断入门](/2026/11/30/arm-gic-interrupt-walkthrough/) · [RISC-V 架构与中断入门](/2026/11/30/riscv-architecture-interrupt-basics/)

![上半图对照 UART 走 GIC SPI 与 APLIC 转 MSI。下半图对照网卡 MSI 经 ITS 或抵达 IMSIC 页](arm-gic-vs-riscv-aia/two-interrupt-paths.svg)

[打开原尺寸对比图](/2026/11/30/arm-gic-vs-riscv-aia/two-interrupt-paths.svg)

## UART 拉起中断线时，谁决定把它送给 B？

| 观察点 | Arm GIC | RISC-V AIA |
|---|---|---|
| UART 接在哪里 | 它接的是共享外设中断 SPI，示例的**架构 INTID 为 40**。这里 SPI 指 Shared Peripheral Interrupt。 | 它接在这组 APLIC 的 **source 7**，平台决定连线以及哪个中断域管它。 |
| 谁选目标 B | 软件在 Distributor（GICD）为 40 配置电平触发、使能与路由，选择 PE B 的亲和性。 | 该域把 source 7 的目标设为 hart B 的 S 态 interrupt file，并指定消息写入的标识 **EIID 42**。平台必须支持这条投递路径。 |
| B 进入中断处理之后 | 从 Group 1 的 CPU 接口确认中断，读 `ICC_IAR1_EL1` 得到 40。 | trap 原因先表明“Supervisor external interrupt”。从 `stopei` 领取顶部外部中断，得到 EIID 42。 |
| UART 交付什么 | 驱动去读 UART 的接收 FIFO，取得 `0x41`。 | 同样要去读 UART 的接收 FIFO，取得 `0x41`。 |

GIC 为这条 SPI 保留了同一个架构编号，路由参数另行决定交给哪个 PE。APLIC 则在有线输入和消息化投递之间做了一次转换。连线决定源号 7，软件在目标中断文件里分配标识 42。另一个 hart 的文件也可以有自己的 42。操作系统还可以把这些硬件编号映射成自己的 IRQ 号。日志里只有一个整数时，先弄清楚它是哪一列。[Arm GIC 的中断类型和路由](https://documentation-service.arm.com/static/68077c770887e84c5ae973da) · [RISC-V AIA 的 APLIC 和 IMSIC](https://docs.riscv.org/reference/aia/_attachments/riscv-interrupts.pdf)

如果所选 APLIC 域工作在 **direct delivery** 模式，APLIC 可以通过目标 hart 对应的投递控制结构直接发外部中断信号，处理程序读该上下文的 `claimi` 领取中断，从返回值的 ID 字段取出源号 7。这一条跳过了 APLIC→IMSIC 的消息写，也用不到示例里的 42。具体实现支持哪种模式，应看平台提供的中断控制器。[AIA 1.0，第 4.8、4.9 节](https://docs.riscv.org/reference/aia/_attachments/riscv-interrupts.pdf)

## 会发 MSI 的网卡怎样找到 B？

网卡的一条接收队列准备好数据，设备按 Host 编程的 MSI-X 表项发一笔写。队列号、MSI-X 表项号和 CPU 最终认出的硬件中断号，是软件要配置关联的几样东西。来看一个假设的绑定。

**装有 ITS 的 GIC 平台。** 设备的消息写被送到 ITS 的翻译入口。ITS 从平台提供的信息识别发送设备的 **DeviceID**，从写入的数据取得 **EventID**。系统预先建立翻译表，例如把该设备的 EventID 5 映射成物理 **LPI 8192**，并通过 collection 选定 PE B 对应的 Redistributor。PE B 最终从 CPU 接口确认 8192。另一块设备也可以用 EventID 5，ITS 查表时还看 DeviceID。8192 是物理 LPI 编号区间的起点，例子假定它可用。ITS 与 LPI 的支持情况取决于具体 GIC 实现。[Arm 的 ITS 翻译和软件编程说明](https://documentation-service.arm.com/static/5f1068720daa596235e7f6ef)

**装有 IMSIC 的 RISC-V 平台。** 软件可以为这条队列分配 hart B 的 S 态文件里的 **EIID 43**。42 已经留给 UART。最终到达 IMSIC 的 MSI 地址选择目标 interrupt file 的接收寄存器，写数据 43 置该标识的 pending 位。网卡自己就能发消息，这条路无需借用 APLIC 的有线输入 7。平台必须给设备配置可达的 MSI 地址及访问权限。采用 IOMMU 并启用相应 MSI 地址翻译时，网卡实际编程的地址还可能先经过翻译，尤其是设备直通给虚拟机时。写成“给网卡填一个物理页地址就行”，会漏掉这层平台工作。[IMSIC 的地址和数据编码](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html) · [RISC-V IOMMU 对虚拟机 MSI 的支持](https://docs.riscv.org/reference/aia/v1.0/IOMMU.html)

排查时，我会把**设备实际发出的地址和数据**与**接收端预期看到的标识**分别记下。网卡的 MSI 已经上总线、PE B 却没进处理函数，在 Arm 上还要问 DeviceID/EventID 命中了哪一项、那项指向哪个 Redistributor。在 RISC-V 上还要问最终写到哪个文件、43 是否在该文件里使能。只看设备有没有把“中断使能”位置一，两边都会少查一段。

## 驱动读走了 A，控制器怎样收尾？

回到电平触发的 UART。接收条件由 UART 硬件决定。读完使 FIFO 低于门限，UART 才会撤下这条请求。新字节到达、同一外设另有原因，都可能让条件继续成立。

- **GIC 的 SPI。** 读取 IAR 确认后，40 进入 active，期间还可能再次 pending。驱动处理源后，通过对应的 `ICC_EOIR1_EL1` 降低运行优先级。合并模式同时解除 active。分离模式还要通过 `ICC_DIR_EL1` 执行 deactivate。若中断线仍有效，解除 active 后，40 可以再次成为待投递项。前面的物理 **LPI** 没有这套 active 状态，仍需按 CPU 接口协议做优先级收尾，但没有 SPI 那步独立的失活操作。[Arm GIC 架构规范，生命周期与 EOI 模式](https://documentation-service.arm.com/static/67eaa4d098aa3c3b6eea7351)
- **IMSIC 的 EIID。** S 态处理程序可用一次 `csrrw rd, stopei, x0` 原子读取并领取顶部标识。返回值的 `[26:16]` 是 11 位的中断标识字段，本例取出 42。成功领取会清除目标文件中该标识的 pending 位。IMSIC 对它没有与 GIC SPI 对称的 active/EOI 步骤。UART 仍由设备驱动服务。[IMSIC 的 trap 处理与 claim](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

APLIC 把**电平源转 MSI**还有个值得单独看的细节。它对一次断言转发 MSI 后，会清除源的 pending，从而避免同一根持续拉高的线不断灌入消息。系统应照顾“处理了一个原因，但外设线仍高”的情况。规范给出的第一种办法，是在中断服务结束前检查 APLIC 输入并继续处理仍在的原因。另一种做法是向所属域的 `setipnum` 写回**原始 source 7**，让当前输入仍为有效电平时重新挂起。可见走到收尾，还可能需要那张 7 ↔ 42 的映射。[AIA 1.0，第 4.9.2 节](https://docs.riscv.org/reference/aia/_attachments/riscv-interrupts.pdf#page=53)

## 要叫醒另一核，或把一个向量交给虚拟机呢？

**核间通知。** 在本例 Arm 环境，PE A 可经 `ICC_SGI1R_EL1` 指定目标和一个 SGI 标识，PE B 在 CPU 接口领取。SGI 使用架构预留的 0～15。采用 IMSIC 的 RISC-V 系统可以为 IPI 保留一个本地 EIID。具备相应权限的软件向 B 的目标中断文件写这个 EIID，就走了同一个消息接收入口。S 态实际是否直接发写，要看操作系统和平台提供的发起方式。若 IPI 能到 B、UART 不能到，再沿各自设备路径查，可以少绕一圈。[Arm GIC 软件概览](https://documentation-service.arm.com/static/5f1068720daa596235e7f6ef) · [RISC-V AIA 的跨 hart 通知示例](/2026/11/30/riscv-aia-interrupt-path/)

**虚拟机。** GICv3 已有虚拟 CPU 接口和 List Registers，可由 hypervisor 描述要投递给客体的虚拟中断。GICv4 增加了在适当配置下向虚拟 PE 直接投递虚拟 LPI 的能力。v4.1 又扩展了虚拟 SGI 等机制。RISC-V 在实现 H 扩展且提供 IMSIC guest interrupt files 的平台上，可以把 MSI 定向到客体对应的文件。两边都要安排设备上下文、投递目标及客体换核时的状态和映射。可直接投递的中断少一次软件转交，并不等于给整块设备自动做好隔离。[Arm GIC 虚拟化支持](https://documentation-service.arm.com/static/67eaa4d098aa3c3b6eea7351) · [RISC-V guest interrupt file 与 MSI 地址翻译](https://docs.riscv.org/reference/aia/v1.0/IOMMU.html)

## 如果有 128 条队列，需要多少个标识？

假设四个端口，每个端口有 16 条 RX、16 条 TX 队列，并要求每条队列独占一个向量，共要 **128 个可区分的通知**。这还没算管理事件。每秒包数与向量数是两回事。多次到达可能只留下一个 pending 位，驱动还得读完成队列，才知道实际处理了多少包。

| 平台条件 | 设计阶段值得先算的账 |
|---|---|
| GIC 已提供 ITS 和物理 LPI | DeviceID/EventID 翻译把设备编号与 CPU 所见 INTID 分开，调亲和性有相应的集合路由。代价是要配置和维护翻译表、LPI 属性及目标 pending 状态。要查实现提供的 ID 位宽和能分配的 LPI 数，不能拿起始编号 8192 当容量。 |
| RISC-V 已提供每 hart 的 IMSIC | 按文件分配 EIID，容易把队列的通知和处理它的核放在一起。AIA 允许一个文件实现 63～2047 个有效标识，实际容量查平台。如果目标 S 态文件只有 63 个，128 个独占身份无法全塞给 hart B，还要给 IPI 等用途留位置。可改亲和性、分散队列，或允许多个队列共享通知。 |
| 系统主要是几个有线 UART、GPIO | 先核对片上连线、驱动支持、路由和唤醒要求。普通 GIC SPI 或实现了 direct delivery 的 APLIC 都可以处理这类源。若还要支持多队列 PCIe 设备，应另查芯片提供的 MSI 接收与隔离路径。 |

如果 UART 与网卡同时有事，B 会先看到谁？在 GIC 上，SPI 和物理 LPI 的优先级可以分别配置，保留 INTID 40、8192 也能改变两者的先后。在 IMSIC 上，只比较 **B 的同一个 S 态文件**内都已使能、均满足门限的 pending 中断，较小的 EIID 优先。按图中配置，UART 的 42 会排在网卡的 43 前面。若网卡对响应时间更敏感，就应在分配 EIID 时先给它预留较小的号。使用 APLIC direct delivery 时，源的优先级另行配置。这些规则决定控制器提供给处理程序的先后，驱动最终什么时候跑完还得看当时系统的负载。[Arm GIC 架构规范](https://documentation-service.arm.com/static/67eaa4d098aa3c3b6eea7351) · [IMSIC 的优先级规则](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

要在两个候选 SoC 间做选择，我会先拿到**这两颗芯片**的控制器版本、ITS 或 IMSIC 容量、设备可用的 MSI 通路，以及目标操作系统的驱动支持。要比较时延，可以固定队列数、亲和性和中断合并策略，分别量空载和拥塞时从设备发出到 handler 开始的时间，报告尾延迟。上面的连线图和容量算例只能告诉我们应当量哪一段。[Arm GIC 架构规范](https://documentation-service.arm.com/static/67eaa4d098aa3c3b6eea7351) · [RISC-V IMSIC 每个文件的容量约束](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)
