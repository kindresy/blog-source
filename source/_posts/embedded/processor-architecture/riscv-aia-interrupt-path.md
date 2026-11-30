---
title: "跟一笔 RISC-V 外部中断：从 APLIC 的输入到 hart 的 IMSIC"
date: 2026-11-30
description: "沿一条串口中断和一条核间通知，分清 APLIC source、目标 hart、interrupt file 和 EIID，辨认中断可能停在哪一步。"
categories: ["嵌入式开发", "处理器架构"]
tags: ["risc-v", "aia", "interrupts", "tutorial"]
permalink: "2026/11/30/riscv-aia-interrupt-path/"
toc: true
---

串口刚收到字符 `A`。读串口的驱动还没运行，我们先沿着通知信号往前走，看看它怎么找到负责这只串口的那颗 CPU。第一次接触 hart、特权级或 MSI，可以先看入门篇，里面从 CPU 正在执行的那条指令讲起。[先读 RISC-V 架构与中断入门](/2026/11/30/riscv-architecture-interrupt-basics/)

读多核芯片的中断拓扑表，如果表里只有一列叫“中断号”，往往填到处理函数就填不下去了。沿途有三个问题要分别回答。外设接在哪根输入线上？送给哪个硬件线程？那个线程领到什么编号，才知道要调用串口驱动？

假设一只 UART 接到 APLIC 的输入 **7**，我们想把它交给 **hart B** 的 S 态软件处理。软件在这个目标上为它分配外部中断标识 **42**。7、B、42 是本文演算用的标记，各管一段，彼此无需数值相同。这里看 RISC-V AIA 的 **MSI 投递模式**，APLIC 把有线中断转成一次内存写，目标 hart 的 IMSIC 收到这笔写。[RISC-V AIA 总览](https://docs.riscv.org/reference/aia/v1.0/intro.html)

![UART 中断经 APLIC 转为 MSI，IPI 可直接写入同一目标中断文件](riscv-aia-interrupt-path/interrupt-path.svg)

[打开原尺寸路径图](/2026/11/30/riscv-aia-interrupt-path/interrupt-path.svg)

## APLIC 认得输入线，IMSIC 认得消息

APLIC（Advanced Platform-Level Interrupt Controller）接收外设的中断线。UART 收到数据后拉起一根线，这根线本身不会说“请找 hart B”。平台连线决定它进哪个 APLIC、属于哪个 source；软件按连线和触发方式配置 source，再给它选投递目标。在多实例系统里，只有“source 7”这三个字不够，另一组 APLIC 完全可以也有自己的 7 号输入。

用 S 态处理这个例子，还要弄清楚**哪个中断域拥有这条源**。如果它原先归 M 态父域管，需要按平台的域层次把它委派给相应的 S 态子域；接下来的使能和目标配置由实际拥有它的域负责。把 S 态处理函数写好了，并不会自动改变这条硬件路由。

当源已挂起、源使能与域投递使能均打开时，APLIC 生成 MSI（Message-Signaled Interrupt）。这笔写可以拆成两半：

| 看哪一半 | 这个例子中的含义 |
|---|---|
| 写到的地址 | 标识 hart B 的 IMSIC 中供 S 态使用的 interrupt file。平台给出 hart 索引与目标文件的映射。这里不涉及虚拟机，guest index 为 0。 |
| 写入的数据 | 在目标文件中置起外部中断标识 42，规范把这个标识称为 EIID。 |

所谓 **interrupt file** 是硬件为一组中断维护的状态，包括哪些标识已挂起、哪些已使能。这里的 file 没有文件系统路径。同一个数值 42 落到不同 hart 或不同特权级的文件中，对应的是不同的状态。[AIA 的 APLIC 目标寄存器与 MSI 转发](https://docs.riscv.org/reference/aia/_attachments/riscv-interrupts.pdf) · [IMSIC 的中断文件与 MSI 地址](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

## 42 已经 pending，为什么 hart 还没进中断？

先看 hart B 的 **S 态文件**。MSI 到达后，42 对应的 pending 位可以已经是 1，但这个 identity 自己的 enable 位仍可能为 0。再往外看，还有整个文件的 `eidelivery` 和优先级阈值 `eithreshold`。阈值为 0 时，所有已使能的标识都能参与投递；阈值非零时，编号小于阈值的标识才符合条件。假设阈值为 32，42 会被挡住，挂起状态依然可以查到。[IMSIC 的使能、阈值与待处理中断](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

这些条件满足后，目标 hart 还要按其特权状态和中断使能规则接受外部中断。在采用 S 态处理的例子里，S 态 trap 入口先看到的是“Supervisor external interrupt”这一类原因；具体到 UART，还要向本 hart 的 S 态 interrupt file 领取当前最高优先级的外部中断标识。

```asm
# S 态 trap 中的两条示意指令：领取当前可处理的外部中断
csrrw t0, stopei, x0
srli  t0, t0, 16
```

这次 CSR 读写会在取得顶部标识的同时执行 claim。右移后若得到 42，便可按软件已建立的 42→UART 映射调用处理函数。如果返回 0，当前没有可领取的标识。领取 IMSIC 里的挂起项以后，驱动仍要按 UART 自己的要求处理接收数据、解除中断条件。两项动作针对不同的硬件状态。[IMSIC 的 trap 处理与 claim 语义](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

假如处理第一个字符时又来了第二个，UART 的中断线可能从头到尾都维持有效电平。在 MSI 模式下，APLIC 发出第一次通知后会清掉这条源的挂起位，持续有效的电平不会自动变成一串新消息。对于这样的电平源，规范给了两种收尾办法。软件可以查看 APLIC 看到的线电平，继续服务到信号撤销，也可以在退出前把 **APLIC 源号 7** 写入本域的 `setipnum`，让控制器按当时的线电平决定是否再次挂起。这里用 7，因为要复查的是输入线，目标文件里的 42 已完成了领号的任务。[AIA 规范 §4.9.2，电平源转成 MSI 后的处理](https://docs.riscv.org/reference/aia/_attachments/riscv-interrupts.pdf)

## 用一条 IPI 拆开排查范围

多核 bring-up 时，一个更小的问题是：**不经过 UART 和 APLIC，能否通知到 hart B？** 在图中，hart A 可以向 hart B 相应中断文件的 `seteipnum_le` 发起一次写，写入软件为 IPI（核间中断）另行分配的有效标识。假设选 23，就要同时保证 B 的目标文件使能了 23，且有处理 23 的逻辑。直接做这种写要有访问目标页的权限。

若 B 能收到 23，至少说明在这个目的文件和配置下，IPI 的请求抵达了 IMSIC，hart 也能进入处理程序。要解释 UART 的 42 仍没出现，还应检查设备本身的事件、APLIC 源所在域与使能、MSI 目标，以及 B 是否单独使能了 42。能收到一个标识，并不能替另一个标识的使能位作证。

回到多核拓扑，最值得随手记下的一行是 **外设 → APLIC 实例与 source → 掌管它的域 → 目标 hart 与特权级 → EIID → 处理函数**。跨 hart 或跨芯粒时，逐一从平台描述查出路由索引、CPU 的硬件编号和中断文件地址；这三列不必等值或等距。这条思路来自整理平台拓扑时遇到的映射问题，图中数值用于说明怎么查表，未做实板投递测量。

换成一块采用 Arm GICv3 的板子，串口依然要等驱动来读，变化的是这根中断线如何路由、CPU 从哪里领号，以及什么时候告诉控制器处理结束。可以接着沿同一个字符走一遍。[跟一笔 Arm GIC 中断](/2026/11/30/arm-gic-interrupt-walkthrough/) · [两种中断架构的取舍](/2026/11/30/arm-gic-vs-riscv-aia/)
