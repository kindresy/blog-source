---
title: "从一个串口字符认识 RISC-V：谁在跑程序，谁来接中断？"
date: 2026-11-30
description: "从一条加法指令讲起，顺着 UART 收到的字符 A 走过处理器、特权级、中断控制器和串口驱动，再回到被打断的程序。"
categories: ["嵌入式开发", "处理器架构"]
tags: ["risc-v", "interrupts", "uart", "tutorial"]
permalink: "2026/11/30/riscv-architecture-interrupt-basics/"
toc: true
---

假设一块开发板正在算一串数的和。现在从电脑串口给这块板发一个字符 `A`。求和程序里没有读串口的代码，板上的系统却能把字符收下来，原来的和也没有算错。字节先到了哪里？当时还在做加法的处理器，怎样抽出时间处理它？

在纸上画两个框。左边是**正在执行程序的处理器**，右边是**能独立收字节的串口外设 UART**。下面一直用这块假想的板子。画到中断控制器时再添框，比较容易看清每个东西究竟做了什么。

## 处理器此刻在做什么

RISC-V 是一种**指令集架构**，简称 ISA。比如软件可以发出 `add t0, t0, t1`，约定的效果是把两个寄存器的整数相加，把结果写回 `t0`。处理器内部怎样搭加法器、用几拍完成，各种芯片可以有自己的设计。至于板上有几路 UART、串口中断接到哪里，则要看具体的**片上系统**（SoC）。SoC 把处理器核、内存接口和外设等部件连在一起。[RISC-V 规范对指令集与硬件平台的说明](https://docs.riscv.org/reference/isa/v20260120/unpriv/intro)

**寄存器**是处理器直接用来存放运算值的小块状态。在求和例子里，`t0` 里放当前总和，`t1` 里放这次要加的数。另有一个程序计数器 **PC**，记录当前指令的地址。知道一个程序执行到了哪里，既要知道 PC，也要知道像 `t0` 这样的寄存器里有什么。手册中的 **RV32、RV64** 区分整数寄存器的基本宽度，称为 **XLEN**，分别为 32 和 64 位。板上的串口照样能一次交给软件一个字节。片上总线有多少根数据线也要另查硬件设计。[RISC-V 整数寄存器与程序计数器](https://docs.riscv.org/reference/isa/v20260120/unpriv/rv32.html)

## 求和的是哪个 hart？

假如板上有两个地方可以各自取指、各自执行程序，一边可以已经算到第十项，另一边还在运行启动代码。RISC-V 把这样一个**有独立指令执行上下文的硬件线程**称为 **hart**。每个 hart 有自己的 PC 和寄存器状态。一个物理核可以只提供一个 hart，也可以通过硬件多线程提供多个 hart。软件线程则由操作系统调度，可以先后在同一个 hart 上运行。

把正在做加法的那一个叫 **hart B**。B 是本文画图用的名字。芯片实际给 hart 分配的硬件编号可以有空档，操作系统展示的逻辑 CPU 序号也可能另有编排。以后看到“把串口分给 B”，意思就是挑准那个能接手工作的硬件执行上下文。[RISC-V 对 hart 的定义](https://docs.riscv.org/reference/isa/v20260120/unpriv/intro) · [特权架构中的 Hart ID](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html)

## 同一个 hart，怎样轮流跑应用和驱动

要让多个应用共用一只 UART，系统得决定谁能直接改它的寄存器。RISC-V 为此定义了不同的**特权级**。M 态（Machine）权限最高，是硬件平台必须具备的一级。有些小控制器只实现 M 态，裸机程序和中断处理代码都运行在这里。支持常规操作系统的平台还可以实现 S 态（Supervisor）和 U 态（User），分别供操作系统内核和普通应用使用。S、U 的有无和实际分工要看平台。[RISC-V 特权级](https://docs.riscv.org/reference/isa/v20260120/priv/priv-intro.html)

本文假设 hart B 正在 U 态运行求和应用，操作系统已经在 S 态装好了串口驱动。应用不必知道 UART 寄存器的地址。驱动负责把收到的字节送入软件接收缓冲区，有程序要读串口时，再从操作系统提供的接口取。这是**同一个 hart 在不同时间运行不同代码**。

UART 也有自己的接收工作。假设它配置为接收队列里有一个字节就拉起中断线。当 `A` 到达时，UART 把 `0x41` 放进本地接收队列（FIFO），随后发出“有数据可读”的通知。这时求和变量还在 B 的寄存器里。串口字节还在 UART 里。**通知**和**数据**从这里开始走两条路。

## “打断”以后，原来的加法怎么办？

hart 可以因为两类事件转到事先设置的处理入口。比如当前指令试图执行不允许的操作，事件跟这条指令直接相关，称为同步**异常**。而 UART 收到字符取决于线上的发送方，跟 B 此刻执行加法还是减法无关，这种异步通知称为**中断**。RISC-V 把因异常或中断而转入处理代码统称为 **trap**。[规范中的异常、中断与 trap](https://docs.riscv.org/reference/isa/v20260120/unpriv/intro)

定时器到期可以针对指定 hart 产生通知。这类按 hart 关联的本地通知不需要先到 UART 所在的外部中断控制器排队。UART 则是一台外设，系统要把它的**外部中断**送到选好的 hart。即使 UART 和处理器集成在同一颗芯片里，从 hart 的角度看，它依然是外部设备。[AIA 对本地与外部中断路径的说明](https://docs.riscv.org/reference/aia/v1.0/intro.html)

等到送给 B 的外部中断被允许响应，B 在指令边界转入操作系统的 trap 入口。硬件记下恢复执行所需的指令地址、原因和特权状态。入口代码再保存处理期间会用到的通用寄存器。否则驱动只要也拿 `t0` 做临时变量，就可能改坏先前算出的总和。到这里，我们已经知道为什么可以打断程序。接下来再把 UART 和 B 中间那段路接上。

## UART 怎么找到 B？看写到哪里、写了什么

传统的 RISC-V 平台可能用平台级中断控制器 **PLIC** 集中接收外设中断，并向选中的 hart 发出有线通知。支持高级中断架构 **AIA** 的平台还有别的选择。下面取 AIA 的 **MSI 投递模式**（Message-Signaled Interrupt，消息中断），它通过一笔特殊的内存写把通知送到目的地。软件事先已经配好了路由。[RISC-V AIA 的有线与消息投递方式](https://docs.riscv.org/reference/aia/v1.0/intro.html)

![一条串口通知从 APLIC 输入 7 到 hart B 的 S 态中断文件，驱动随后从 UART 取出字符 A](riscv-architecture-interrupt-basics/uart-interrupt.svg)

[打开原尺寸图](/2026/11/30/riscv-architecture-interrupt-basics/uart-interrupt.svg)

| 路径 | 这次发生的事 |
|---|---|
| UART → APLIC | APLIC（Advanced Platform-Level Interrupt Controller）是接外设中断线的平台控制器。假设 UART 接在它的输入 **7**。这只说明信号从哪个入口进来。 |
| APLIC → IMSIC | APLIC 按路由发一笔 MSI 写。**写地址**选中 hart B 的 S 态中断文件。**写入的数**是软件为这项通知分配的 **42**，称为 EIID（External Interrupt Identity，外部中断标识）。 |
| IMSIC → hart B | IMSIC（Incoming Message-Signaled Interrupt Controller）是靠近目标 hart 的消息中断控制器。所谓中断文件（interrupt file）是一组硬件状态，记着哪些标识已挂起、哪些已使能。它记下 42。满足使能等条件时，向 B 提示 S 态外部中断。 |

这笔写常被叫作“敲门铃”。地址决定敲哪扇门，写入的 42 则让接收方知道该调用哪个处理函数。**串口字符仍是留在 UART 里的 `0x41`**，既没有塞进这笔门铃写，也没有放在 IMSIC 里。输入 7、hart B 和 EIID 42 是三个独立的教学编号与标记。[IMSIC 怎样接收 MSI](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

## 中断处理函数终于读到了 A

B 的 S 态入口先看到“外部中断”这个原因。内核从本 hart 的中断文件领取标识 42，根据启动时登记的对应关系调用 UART 的**中断处理函数**（handler）。处理函数是驱动提供的一段普通软件，知道怎样读设备的状态、怎样取数据。在本例里，它检查接收就绪，取出 `0x41`，放入软件缓冲区，并按该 UART 的要求处理接收中断条件。

领取 42 和读走 `A` 是两件不同的事。即使软件已经在 IMSIC 侧领取了这次通知，UART 侧还可能有更多字节等着处理。图里给这两个动作各画了一支箭头，一支把“谁需要服务”送来，另一支才把数据读走。

假设这次没有调度到别的任务，入口的返回路径恢复保存的寄存器，并执行 S 态的 trap 返回指令 `sret`。B 凭保存的地址和特权状态继续运行原来的 U 态程序，`t0` 还是先前的和。之后程序若去读串口，内核可以把缓冲区里的那个字节交给它。[RISC-V 特权架构中的 trap 返回](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html)

如果下次的问题变成“接收就绪了，为什么 B 迟迟没进处理函数”，再查输入线、路由、挂起位和使能位就有了顺序。进阶篇沿用同一组 7、B 和 42，逐段追这一次投递。[跟一笔 RISC-V 外部中断：从 APLIC 的输入到 hart 的 IMSIC](/2026/11/30/riscv-aia-interrupt-path/)

想看真正运行的操作系统怎样找到串口驱动，可以换到 Zephyr 的 QEMU 板。那块板用传统 PLIC，串口仍然是同一个问题，这次可以一路读到驱动回调和线程里的回显代码。[跟读 Zephyr 的 RISC-V 串口中断软件栈](/2026/11/30/zephyr-riscv-uart-interrupt-stack/)
