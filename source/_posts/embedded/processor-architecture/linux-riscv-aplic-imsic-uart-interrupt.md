---
title: "串口收到一个 A，Linux 怎么知道？"
date: 2026-11-30 15:03:00
description: "给 QEMU 的串口发一个 A，沿 APLIC 和 IMSIC 看通知怎样到达 CPU，再回到 8250 驱动，看它从哪儿读出了字母。"
categories: [嵌入式开发, 处理器架构]
tags: [risc-v, linux, aplic, imsic, uart, interrupts, code-analysis]
permalink: 2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/
toc: true
---

我让 Linux 上的一个小程序等着读串口，然后从另一头发了一个 `A`。隔了半秒，我才发回车。程序分两次读，第一次就拿到了 `A`。在这半秒里，谁告诉它字母到了？

先看字母停在哪里。串口收到 `A`，把它放进自己的接收队列。CPU 可以忙别的，不必一遍遍跑来问。等串口需要人来取数据，它就发个通知，让 CPU 暂时转去处理这件事。这叫**中断**。Linux 收到通知，安排专管串口的那段代码，也就是**串口驱动**，回来取走 `A`。

## 如果半路拦下通知，能看到字母吗？

在这块 QEMU 模拟的板子上，串口接着一个中断控制器，叫 **APLIC**。要报信时，串口把接向 APLIC 的那根线拉高，表示“我这儿有事”。APLIC 知道是哪根线在叫，也知道该通知谁，就往 CPU 那头的另一个部件 **IMSIC** 写一个号码。这次写的是 **2**。IMSIC 记下“2 号有事”，提醒 CPU 来处理。到这里，`A` 还好端端地待在串口里。

Linux 来领取通知。它在启动时已经记好了 2 号和哪个驱动有关，于是找到 **8250**，也就是管这类串口的驱动。驱动回到串口，读它的**接收寄存器**，拿出来的才是 `A`。接着 Linux 的终端层 **TTY** 把字节交给在 `/dev/ttyS0` 上等待读取的程序。下图可以顺着通知读一遍，再从驱动折回去，看它从哪里取到了字母。

![通知先经 APLIC、IMSIC 送到 CPU；字母 A 留在串口，等驱动回来取，再送到程序](linux-riscv-aplic-imsic-uart-interrupt/uart-irq-route.svg)

[打开原尺寸路径图](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/uart-irq-route.svg)

## 怎么知道 A 没等回车？

上一回在 Zephyr 上，演示程序攒够一行才肯回显。为了单看接收，这次把 Linux 的串口设成 `raw` 模式，关掉回显，让程序每次只读一个字节。我从管道发送 `A`，第二次才送回车。程序每读完一次就把计数记到内存里，等两次都结束才打印，免得打印本身也给串口添上一笔发送。[上一篇 Zephyr 的 PLIC 串口中断](/2026/11/30/zephyr-riscv-uart-interrupt-stack/)

| 什么时候看 | 串口中断处理了几次（累计） | 驱动收了几个字节（累计） | 程序本次拿到什么 |
|---|---:|---:|---|
| 串口打开，先记底数 | 41 | 0 | 还在等 |
| 发了 A，第一次读完 | 42 | 1 | `0x41`，字母 A |
| 又发回车，第二次读完 | 43 | 2 | `0x0d`，回车 |

看头两行就够回答这个问题。第一次读完时，驱动只收了一个字节，程序读到的正是 `A`。三次采样里发送计数始终是 465。这里两次输入隔得远，各引起一次中断。如果一串字符挨着来，驱动一次可以取走好几个。[本次串口计数和断点实录](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/qemu-route.txt)

## 开机时，Linux 怎么知道串口接在哪儿？

实验用的是 QEMU 9.2.4 模拟的 RISC-V `virt` 板，参数 `aia=aplic-imsic` 选中图里的两个控制器。固件是 OpenSBI v1.5.1，系统是 Alpine 的 Linux `6.12.119-0-lts`。只开了一个能独立执行指令的硬件线程，RISC-V 把它叫作 **hart**，这次就是 hart 0。下文的内核源码取自 Linux 稳定树 `v6.12.119`。[QEMU 的 AIA 机器配置](https://www.qemu.org/docs/master/specs/riscv-aia.html) · [RISC-V 中断架构入门](/2026/11/30/riscv-architecture-interrupt-basics/) · [APLIC 输入与 IMSIC 的硬件路径](/2026/11/30/riscv-aia-interrupt-path/)

Linux 开机时有一张现成的“接线图”，叫**设备树**。在已经启动的系统里打开 `/sys/firmware/devicetree/base/soc`，从串口节点沿着引用向上找，就能把图里的线对上。`phandle` 是树给节点起的号码，作用是让一个节点可以指到另一个节点。

| 看哪个节点 | 这台机器写了什么 | 能回答什么 |
|---|---|---|
| 串口 `serial@10000000`，兼容 `ns16550a` | `interrupt-parent = <6>`，`interrupts = <10 4>` | 顺着节点号 6 找到 APLIC。串口接它的**第 10 路**，把这根线拉高就表示有请求。这里的 4 规定触发方式。 |
| APLIC `interrupt-controller@d000000` | `phandle = <6>`，`msi-parent = <4>` | 它要发通知时，去找节点号 4，即下面的 IMSIC。 |
| IMSIC `interrupt-controller@28000000` | `phandle = <4>`，`interrupts-extended = <2 9>` | 它能打断 hart 0。这里的 2 用来引用 hart 的本地控制器，9 表示处理器会收到一类叫“S 态外部中断”的通知。 |

硬件上还有一道权限分工。先启动的 OpenSBI 运行在机器态（M 态），按这份接线图把 1 到 96 号源交给监督态（S 态）的 APLIC 子域，并配置发通知所需的地址。第 10 路串口就在这个范围里。接下来 Linux 在 S 态接手。`aplic_probe()` 看到 `msi-parent`，打开 APLIC 的 MSI 模式。**MSI** 就是刚才说的“往约好的地址写一个号码来报信”。开机日志里可以找到 `96 interrupts forwarded to MSI base 0x0000000028000000`。[OpenSBI 的源委托和 MSI 地址设置](https://github.com/riscv-software-src/opensbi/blob/v1.5.1/lib/utils/irqchip/aplic.c#L211-L260) · [Linux 选择 APLIC 模式](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-main.c#L182-L208) · [Linux 设置 DOMAINCFG](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-main.c#L83-L108)

## 看到 2 号通知，该找谁？

设备树能说清“第 10 路接着串口”。Linux 还得给这路串口在接收端留一个通知号，再登记谁来处理它。

先准备接收端。IMSIC 为每个 hart 和相应的特权级保存一组状态，记录哪些号码允许投递、哪些已经在等处理，规范叫它 *interrupt file*。这次用 hart 0 的 S 态文件。内核先把“外部中断来了”的公共入口接到 `imsic_handle_irq`。随后，IMSIC 和 APLIC 驱动各建一个 `irq_domain`，也就是内核用来登记某个控制器的编号和对应关系的地方。[IMSIC 登记外部中断入口](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-early.c#L150-L188) · [IMSIC 建立父域](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L315-L368) · [APLIC 建立子域](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L245-L282)

探测串口时，8250 驱动用 `platform_get_irq(..., 0)` 取这个设备的第一条中断资源。APLIC 驱动从 `<10 4>` 读出源号和触发方式。Linux 为这条中断分配自己的 IRQ 号，本次是 **11**。IMSIC 驱动则为它在 hart 0 的文件里分配了本地号码 **2**，规范称为 **EIID**。所以“2 号”只在这个文件里有意义。换一个 CPU 或换一次资源分配，应以当时的映射为准。[8250 探测设备](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_of.c#L124-L161) · [串口框架取得 IRQ](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/serial_port.c#L261-L281) · [APLIC 翻译中断属性](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-main.c#L66-L80) · [IMSIC 分配向量](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L146-L165)

**8250 怎样登记自己？** 第一次启用这个终端端口时，它调用 `request_irq`。看这个调用的前两个参数。`up->port.irq` 这次是 11，`serial8250_interrupt` 是这条 IRQ 要调用的函数。[TTY 激活端口](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/serial_core.c#L2001-L2018) · [8250 建立 IRQ](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_core.c#L158-L173)

```c
ret = request_irq(up->port.irq, serial8250_interrupt,
          up->port.irqflags, up->port.name, i);
```

**怎样让 APLIC 以后每次都发 2？** 激活中断路由时，IMSIC 驱动先组好下列三项。前两行合起来是目标中断文件的地址，最后一行装本地号码 2。前面调用 `imsic_cpu_page_phys(vec->cpu, 0, &msi_addr)` 时，已经选定这个 hart 自身的 S 态文件。[MSI 域激活](https://github.com/gregkh/linux/blob/v6.12.119/kernel/irq/msi.c#L680-L688) · [IMSIC 组装地址和数据](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L66-L79)

```c
msg->address_hi = upper_32_bits(msi_addr);
msg->address_lo = lower_32_bits(msi_addr);
msg->data = vec->local_id;
```

APLIC 的每一路输入各有一个叫 `TARGET` 的目标寄存器。下面前两行按源号选中串口的那一格，接下来填上目标 hart、guest 索引和 EIID，最后写回。从此，第 10 路一旦来请求，APLIC 就知道通知该往哪里送。[APLIC 写每个源的 TARGET](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L99-L129)

```c
target = priv->regs + APLIC_TARGET_BASE;
target += (d->hwirq - 1) * sizeof(u32);
val = FIELD_PREP(APLIC_TARGET_HART_IDX, hart_index);
val |= FIELD_PREP(APLIC_TARGET_GUEST_IDX, guest_index);
val |= FIELD_PREP(APLIC_TARGET_EIID, msg->data);
writel(val, target);
```

在发 `A` 之前，我从 QEMU 读回了 `TARGET[10] = 0x00000002`。方括号里的 10 是**哪根输入线**，右边的值表示 hart 索引 0、guest 索引 0、EIID 2。另一个寄存器 `SOURCECFG[10] = 0x6` 表示高电平有效，和设备树里的触发标志 4 描述了同一件事。要让它开始工作，还要放行 IMSIC 的目标向量、APLIC 的这一路输入，并让 8250 打开 UART 自己的接收中断。后者先把接收使能位记进 `IER` 的软件副本，再由串口参数设置路径写回硬件。[APLIC 的双层 unmask](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L23-L33) · [8250 准备 IER](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L2438-L2443) · [写回 UART 的 IER](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L2810-L2832)

## 字符到达时，跟着断点走一遍

我用同一个镜像重新开机，这次接上 GDB 调试器，仍然先发一个 `A`。下面四行按实际停下来的先后排列。每停一次，Linux 就多知道一点，直到驱动把字母取出来。

```text
imsic_handle_irq scause=0x8000000000000009
kernel stopei claim returned 0x20002, EIID=2
serial8250_interrupt virq=11
uart_insert_char lsr=0x61 byte=0x41
```

**第一行，CPU 知道有外设在叫它。** 串口的接收队列有数据，拉高第 10 路。按刚才的路由，APLIC 向 `0x28000000` 写 2，IMSIC 记下这个待处理身份。实验在两头看到了配置和领取结果，中间这笔写的地址和内容可以从 QEMU 的设备模型还原。hart 进入内核时，`scause` 的最高位表示中断，低位 **9** 说明这是 S 态外部中断。汇编入口保存现场并调用 `do_irq()`，本地控制器用 `stopi` 查中断类别，找到处理外部中断的入口。很多外设共用这个入口。[QEMU 9.2.4 生成 MSI 写入的位置](https://github.com/qemu/qemu/blob/v9.2.4/hw/intc/riscv_aplic.c#L375-L429) · [RISC-V 的 trap 入口](https://github.com/gregkh/linux/blob/v6.12.119/arch/riscv/kernel/entry.S#L174-L192) · [do_irq 的处理](https://github.com/gregkh/linux/blob/v6.12.119/arch/riscv/kernel/traps.c#L388-L422) · [本地控制器读取 TOPI](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-intc.c#L37-L43)

**第二行，Linux 领到了 2 号。** 看 IMSIC 入口下面这两行 C。这里的 `CSR_TOPEI` 对应 S 态寄存器 `stopei`。和上一段的 `stopi` 相比，多了一个 `e`。这次要问的是“刚才是哪一个外部通知？”

```c
while ((local_id = csr_swap(CSR_TOPEI, 0))) {
    local_id >>= TOPEI_ID_SHIFT;
```

第一行把“读到号码”和“领走这一笔”合在一条处理器指令里。我把断点设在这条指令**之后**，直接看内核已取回的 `a5`，值是 `0x20002`。第二行右移 16 位，得到身份 **2**。低位那个 2 是同一身份的优先级。这样看寄存器，就不会为了观察而多领走一次通知。[IMSIC 领取中断的循环](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-early.c#L84-L109) · [AIA 规范中 *topei* 的字段与领取语义](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

**第三行，轮到 8250。** 内核用“本 CPU、号码 2”查出向量，再由 `generic_handle_domain_irq()` 找到那份 Linux IRQ 记录，调用先前登记的处理函数。于是 `serial8250_interrupt` 的入参是 **11**。若跟着源码看 `hwirq`，先认清它属于哪个控制器。这个版本的 IMSIC 父域用 Linux IRQ 号做查找键，APLIC 子域保存接线的源号 10。[IMSIC 的向量查找和域分派](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-early.c#L97-L109) · [父域查找键的登记](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L155-L163) · [APLIC 选择的流处理函数](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L146-L173)

**第四行，终于看到 A。** 8250 先检查 UART 的中断标识寄存器 `IIR` 和线路状态寄存器 `LSR`。如果有字符可读，就会执行下面的 `serial_in(up, UART_RX)`。这一步才真正从串口取数。`A` 的字节值就是十六进制的 **`0x41`**。[8250 分派到端口](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_core.c#L68-L102) · [IIR 与接收分支](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L1889-L1959) · [读取字符和更新 rx 计数](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L1686-L1705)

```c
if (likely(lsr & UART_LSR_DR))
    ch = serial_in(up, UART_RX);
```

接着在 `uart_insert_char()` 入口，GDB 看到字符参数为 `0x41`，`LSR = 0x61` 的最低位也表明数据就绪。驱动可以继续读下一字节，读完这一批，用 `tty_flip_buffer_push()` 让 TTY 把数据送往等在 `read()` 上的程序。先前普通运行里读到的那个 `A`，到这一步就有了来处。[把字符交给 TTY](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L1733-L1767) · [TTY 把缓冲区交给行规程](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/tty_buffer.c#L452-L497)

还有一个调试时用得上的细节。**领走通知**会清掉 IMSIC 里这一笔待处理状态。**取走字符**才会消除串口因这个字符而请求服务的条件。由于这里是电平触发，处理函数结束时，Linux 还会把源号 10 写到 APLIC 的 `setipnum_le`，让它重看这根线。如果串口仍在请求服务，就再通知一次。之后，内核恢复现场，用 `sret` 从中断返回。[内核先调用 action 再做 EOI](https://github.com/gregkh/linux/blob/v6.12.119/kernel/irq/chip.c#L716-L722) · [APLIC 对电平源的收尾](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L35-L64) · [RISC-V 的返回指令](https://github.com/gregkh/linux/blob/v6.12.119/arch/riscv/kernel/entry.S#L270-L285)

## 在自己的机器上，先看哪两个数？

我会先在 `/proc/interrupts` 找行尾的 `ttyS0`，记下累计次数，再去 `/proc/tty/driver/serial` 记下 `rx`。发一个字节，看相邻两次采样各增加多少。前一个数说明 CPU 处理过这路中断，后一个数说明串口驱动收到了数据。如果两者都增加，而读程序依然在等，就该回来看终端有没有设成“等一整行”，以及程序究竟要求读几个字节。此时盯着 IMSIC 里的号码，已经帮不上读字符的忙了。

要复查图里的号码，可以用 `-M virt,aia=aplic-imsic -accel tcg -smp 1` 和带 `CONFIG_RISCV_APLIC_MSI`、`CONFIG_RISCV_IMSIC`、8250 设备树驱动的内核启动。附件里有两轮运行的观测记录，还有内核包的下载地址和启动命令。想自己设断点，用与运行内核匹配的 `System.map` 并按附件关闭本次地址随机化，就能定位上述函数。[复查材料、打包命令和两轮实录](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/qemu-route.txt) · [这次运行的访客 /init 脚本](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/guest-init.txt)

文中 Linux C 代码按所链行号摘自稳定树 v6.12.119。IMSIC 和 APLIC 文件署名 Western Digital 与 Ventana Micro Systems（GPL-2.0），8250 文件保留 Russell King 等原作者署名（GPL-2.0-or-later）。[Linux 的许可文本](https://github.com/gregkh/linux/blob/v6.12.119/LICENSES/preferred/GPL-2.0)
