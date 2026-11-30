---
title: "跟一笔 Linux 串口中断：从 APLIC 源 10 到 IMSIC，再到 8250 收下 A"
date: 2026-11-30 15:03:00
description: "在 QEMU virt 上运行 OpenSBI 和 Linux 6.12，用同一个字符核对设备树、APLIC 的 TARGET 寄存器、IMSIC 的领取结果，以及 8250 交给 TTY 的字节。"
categories: [嵌入式开发, 处理器架构]
tags: [risc-v, linux, aplic, imsic, uart, interrupts, code-analysis]
permalink: 2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/
toc: true
---

往 QEMU 的串口发一个 `A`。上一回跑 Zephyr，我在 PLIC 的 claim 寄存器里等到了串口的源号 10。这回换成 Linux，串口依然接在第 10 路，断点却先后报出 **9、2、11**。等到 8250 驱动把数据递给 TTY，才第一次在这几个断点里看见了真正的字符 **`0x41`**。这三个数从哪儿来？为什么领中断时连串口的源号都看不到？[上一篇 Zephyr 的 PLIC 串口中断](/2026/11/30/zephyr-riscv-uart-interrupt-stack/)

用来接这个字符的是 **QEMU 9.2.4 的 RISC-V `virt` 板、OpenSBI v1.5.1 和 Alpine 的 Linux `6.12.119-0-lts`**。只开一个 hart（硬件线程），Linux 在 S 态（监督态）运行。机器参数明确选了 `aia=aplic-imsic`。下面先看开机时是谁接的线，再送字符、跟踪断点。内核代码固定到稳定树 `v6.12.119`，普通运行与挂 GDB 的运行各有一份记录。[QEMU 的 AIA 机器配置](https://www.qemu.org/docs/master/specs/riscv-aia.html) · [本次设备树、寄存器和断点实录](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/qemu-route.txt)

![从开机配置到输入 A：APLIC 将源 10 转为 EIID 2，hart 0 经外部中断进入 Linux，8250 读出 0x41](linux-riscv-aplic-imsic-uart-interrupt/uart-irq-route.svg)

[打开原尺寸路径图](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/uart-irq-route.svg)

## 开机后，沿设备树找串口上游

先记住两个部件。**APLIC** 接外设的中断线，这块板让它把线上的请求转成一次内存写，也就是 MSI（消息信号中断）。**IMSIC** 在 hart 这一头接这笔写。它给不同特权级提供各自的 *interrupt file*，里面记录哪些外部中断身份已经挂起、哪些允许投递。这里的“文件”指硬件维护的一组状态。Linux 使用的是 hart 0 的 S 态文件。[RISC-V 中断架构入门](/2026/11/30/riscv-architecture-interrupt-basics/) · [APLIC 输入与 IMSIC 的硬件路径](/2026/11/30/riscv-aia-interrupt-path/)

在已经启动的 Linux 里读 `/sys/firmware/devicetree/base/soc`，沿三条属性就能找到整条线。表里的尖括号按设备树的 32 位单元写，每个 `phandle` 都是这份树内部用来引用节点的编号。

| 从哪里读 | 这台机器给出的属性 | 顺着它能找到什么 |
|---|---|---|
| `serial@10000000`，兼容 `ns16550a` | `interrupt-parent = <6>`，`interrupts = <10 4>` | 6 指向 S 态 APLIC。按它的 binding，10 是输入源号，4 是高电平触发。 |
| `interrupt-controller@d000000`，S 态 APLIC | `phandle = <6>`，`msi-parent = <4>` | 4 指向接收 MSI 的控制器。上一行的触发标志碰巧也是 4，两个属性的含义各自独立。 |
| `interrupt-controller@28000000`，S 态 IMSIC | `phandle = <4>`，`interrupts-extended = <2 9>` | 2 指向 hart 0 的本地中断控制器，9 是 S 态外部中断的原因码。这个 2 只是节点引用。 |

启动比这三行再早一步。QEMU 交给固件的设备树还描述了 M 态 APLIC，把 1 到 96 号源委托给 S 态子域，10 就在其中。OpenSBI 的初始化代码按这个范围写父域的 `sourcecfg`，并配置供 MSI 使用的地址。等到 OpenSBI 把执行权交给 S 态 Linux，串口由 S 态 APLIC 管。Linux 的 `aplic_probe()` 读到该节点有 `msi-parent`，进入 `aplic_msi_setup()`，在 `DOMAINCFG` 设置投递使能和 MSI 模式。启动日志留下了对应的一行：`96 interrupts forwarded to MSI base 0x0000000028000000`。[OpenSBI 的源委托和 MSI 地址设置](https://github.com/riscv-software-src/opensbi/blob/v1.5.1/lib/utils/irqchip/aplic.c#L211-L260) · [Linux 选择 APLIC 模式](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-main.c#L182-L208) · [Linux 设置 DOMAINCFG](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-main.c#L83-L108)

## 哪一步才把 10、2、11 连起来？

内核先安排 hart 的公共入口。IMSIC 的早期驱动把 `RV_IRQ_EXT`（本例为 9）映射进 hart 本地中断控制器的 `irq_domain`，给它挂上 `imsic_handle_irq`。后面 IMSIC 的平台驱动建立可分配向量的父域，APLIC 驱动在其下建立 `DOMAIN_BUS_WIRED_TO_MSI` 子域。把 `irq_domain` 理解成 Linux 管一组中断编号和映射关系的地方即可。到这儿任何接在 APLIC 上的合适外设都可以申请中断，串口自己的映射则要在设备探测时建立。[IMSIC 登记外部中断入口](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-early.c#L150-L188) · [IMSIC 建立父域](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L315-L368) · [APLIC 建立子域](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L245-L282)

**串口探测时**，设备树的 8250 驱动读端口属性。`platform_get_irq(..., 0)` 取这个设备的第一条中断资源；APLIC 翻译 `<10 4>`，得到它自己域内的硬件源号 10 和触发类型。Linux 为这条映射分配了 `virq`（供驱动使用的 Linux IRQ 号），本次为 **11**。父域还要从可用 CPU 和本地向量中分配一对 `(CPU, local_id)`。这次分到 hart 0、`local_id = 2`。这个本地身份就是 **EIID**，在当前 IMSIC 文件内有意义。换一份硬件描述或改变设备探测顺序，驱动仍应请求分配到的 IRQ。[8250 探测设备](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_of.c#L124-L161) · [串口框架取得 IRQ](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/serial_port.c#L261-L281) · [APLIC 翻译中断属性](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-main.c#L66-L80) · [IMSIC 分配向量](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L146-L165)

**TTY 首次激活端口时**，8250 的 `startup` 把处理函数挂到这条 IRQ 上。对本例这条线，下面是首次登记时实际使用的调用。第一个参数在本次启动中是 11，第二个参数就是稍后能下断点的入口。[TTY 激活端口](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/serial_core.c#L2001-L2018) · [8250 建立 IRQ](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_core.c#L158-L173)

```c
ret = request_irq(up->port.irq, serial8250_interrupt,
          up->port.irqflags, up->port.name, i);
```

路由也要落到硬件上。MSI 域激活时，内核先组装一条 MSI 消息，再调用控制器方法写入配置。看 IMSIC 驱动里的三行，它先前已用 `imsic_cpu_page_phys(vec->cpu, 0, &msi_addr)` 找到目标 CPU 的中断文件页。这里已经选定 S 态 IMSIC；参数 0 表示使用该 hart 自身的文件，guest 文件留给虚拟机。**地址选文件，写入的数据选这个文件里的身份**。[MSI 域激活](https://github.com/gregkh/linux/blob/v6.12.119/kernel/irq/msi.c#L680-L688) · [IMSIC 组装地址和数据](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L66-L79)

```c
msg->address_hi = upper_32_bits(msi_addr);
msg->address_lo = lower_32_bits(msi_addr);
msg->data = vec->local_id;
```

接力的是 `aplic_msi_write_msg()`。它从地址解出 hart 和 guest 索引，然后用 APLIC 自己的 `d->hwirq` 找 **哪一路输入的 TARGET**。最后一行写的是配置寄存器。以后每次串口有事，APLIC 都可以照这个目标投递。[APLIC 写每个源的 TARGET](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L99-L129)

```c
target = priv->regs + APLIC_TARGET_BASE;
target += (d->hwirq - 1) * sizeof(u32);
val = FIELD_PREP(APLIC_TARGET_HART_IDX, hart_index);
val |= FIELD_PREP(APLIC_TARGET_GUEST_IDX, guest_index);
val |= FIELD_PREP(APLIC_TARGET_EIID, msg->data);
writel(val, target);
```

串口已打开、主机尚未发送 `A` 时，我从 QEMU monitor 读了一次：`SOURCECFG[10] = 0x6`，表示高电平触发；`TARGET[10] = 0x00000002`，对应 hart 索引 0、guest 索引 0、EIID 2。前者与设备树的 `4` 指向同一种触发方式，设备树和寄存器用的是各自的编码。收到字符还需要两处放行：中断控制器驱动解除目标向量和 APLIC 源的屏蔽，8250 则在启动中准备 `IER` 的接收使能位，由串口参数设置路径写回硬件。开机能打印出 `ttyS0` 只说明串口能输出；这里真正要试的是输入。[APLIC 的双层 unmask](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L23-L33) · [8250 准备 IER](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L2438-L2443) · [写回 UART 的 IER](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L2810-L2832)

## 发出 A 以后，hart 从哪里认出串口？

字符 `0x41` 进入 UART 的接收 FIFO。UART 有接收中断待处理，把连着 APLIC 源 10 的线拉高。APLIC 按刚才的 TARGET 产生 MSI，向 `0x28000000` 处的 S 态文件写入 **2**。QEMU 的 APLIC 模型里可以找到这笔小端 32 位写。中断消息里只有身份；字符 `0x41` 这时仍在 UART 里。实验读到了源端的 TARGET 和目的端领取的 EIID，中间的写事务由模型源码解释。[QEMU 9.2.4 生成 MSI 写入的位置](https://github.com/qemu/qemu/blob/v9.2.4/hw/intc/riscv_aplic.c#L375-L429)

IMSIC 把身份 2 标为待处理。这个身份已使能，文件也允许投递，hart 0 收到 **S 态外部中断**。陷入内核时，第一层看到的是 `scause = 0x8000000000000009`。最高位表示中断，低位 9 只够把工作交给处理外部中断的代码。Linux 从 `stvec` 指向的汇编入口保存现场，转入 `do_irq()`。在启用 AIA 的这个内核里，hart 本地控制器读 `stopi`，用其报告的中断类别派发到前面挂好的 `imsic_handle_irq`。[RISC-V 的 trap 入口](https://github.com/gregkh/linux/blob/v6.12.119/arch/riscv/kernel/entry.S#L174-L192) · [do_irq 的处理](https://github.com/gregkh/linux/blob/v6.12.119/arch/riscv/kernel/traps.c#L388-L422) · [本地控制器读取 TOPI](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-intc.c#L37-L43)

现在才轮到 **`stopei`**，比上面的 `stopi` 多一个 `e`。它回答“这个外部中断文件中，下一个可领取的身份是什么”。内核的循环开头如下。`CSR_TOPEI` 在 S 态构建中对应 `stopei`，这次读写操作一并领取最前面的外部中断。[IMSIC 领取中断的循环](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-early.c#L84-L109)

```c
while ((local_id = csr_swap(CSR_TOPEI, 0))) {
    local_id >>= TOPEI_ID_SHIFT;
```

我把 GDB 断点放在内核执行 `csrrwi a5,stopei,0` **之后**，看它已经取回的 `a5`。寄存器值是 `0x20002`，右移 16 位得到 **2**，正好对上之前读到的 `TARGET[10]`。低位的 2 是规范给同一身份编码的优先级。这样停下来也不会多领取一笔中断。[AIA 规范中 *topei* 的字段与领取语义](https://docs.riscv.org/reference/aia/v1.0/IMSIC.html)

驱动用 `imsic_vector_from_local_id(cpu, local_id)` 查本 CPU 的向量，再把 `vec->hwirq` 交给 `generic_handle_domain_irq()`。这里容易看岔：在这个版本的 **IMSIC 父域**，分配时把 `virq` 本身登记为域内查找键；在 **APLIC 子域**，`hwirq` 才是接线的源号 10。查回同一个 Linux IRQ 描述符后，`handle_fasteoi_irq` 调用登记的 action。于是下一个断点 `serial8250_interrupt(int irq, ...)` 里，`irq` 已经是 **11**。[IMSIC 的向量查找和域分派](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-early.c#L97-L109) · [父域查找键的登记](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-imsic-platform.c#L155-L163) · [APLIC 选择的流处理函数](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L146-L173)

## 领走了中断，谁把字节读出来？

`serial8250_interrupt` 会逐个询问挂在这条 IRQ 上的串口。本例走通用 8250 处理函数，先读 UART 的 **IIR**（中断标识寄存器），再看 **LSR**（线路状态寄存器）。若接收数据已就绪，就进入 `serial8250_rx_chars()`。在它调用的 `serial8250_read_char()` 里，取走 `A` 的指令对应下面两行 C。`UART_RX` 选的是串口的接收寄存器。[8250 分派到端口](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_core.c#L68-L102) · [IIR 与接收分支](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L1889-L1959) · [读取字符和更新 rx 计数](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L1686-L1705)

```c
if (likely(lsr & UART_LSR_DR))
    ch = serial_in(up, UART_RX);
```

随后 `uart_insert_char()` 把字符交给 TTY 的接收缓冲区。GDB 在这里停下时，字符参数是 **`0x41`**，LSR 是 `0x61`，其中最低位 `DR=1` 表示有数据。8250 在同一轮里可以继续取 FIFO 中的字符，本轮结束时用 `tty_flip_buffer_push()` 通知 TTY 继续投递。行规程处理后，等在 `read()` 的进程就能取到数据。这次给 `ttyS0` 设置了 raw 模式且每次只读一个字节，所以第一个 `read` 在 `A` 到达后就能返回，回车稍后由第二次读取单独收到。[把字符交给 TTY](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/serial/8250/8250_port.c#L1733-L1767) · [TTY 把缓冲区交给行规程](https://github.com/gregkh/linux/blob/v6.12.119/drivers/tty/tty_buffer.c#L452-L497)

电平中断还有一步收尾。处理函数返回，`handle_fasteoi_irq` 做 EOI（本轮处理结束）。Linux 的 APLIC MSI 驱动把当前电平源的编号写入 `setipnum_le`，本例写 **10**，让 APLIC 重看输入线。如果 UART 仍在请求服务，APLIC 可以再次把它置为待处理；若线已经撤销，到此就结束了。前面领取 EIID 2 解决的是 IMSIC 文件里的待处理状态，读 UART 接收寄存器解决的是外设为何拉高这根线。最后，汇编入口恢复现场，用 `sret` 离开这次陷入。[内核先调用 action 再做 EOI](https://github.com/gregkh/linux/blob/v6.12.119/kernel/irq/chip.c#L716-L722) · [APLIC 对电平源的收尾](https://github.com/gregkh/linux/blob/v6.12.119/drivers/irqchip/irq-riscv-aplic-msi.c#L35-L64) · [RISC-V 的返回指令](https://github.com/gregkh/linux/blob/v6.12.119/arch/riscv/kernel/entry.S#L270-L285)

## 把源码和两次运行对在一起

第一轮让主机通过管道发原始 `41`，半秒后再发 `0d`。访客进程独占 `ttyS0` 输入，关闭回显，每次 `dd bs=1 count=1` 只取一个字节；三个时刻的计数先存在内存里，最后才打印。这样，测量过程本身不会往正在测的 UART 里加输出。

| 访客采样点 | `/proc/interrupts` 的 ttyS0 计数 | 8250 的 rx / tx | 用户态本次读到 |
|---|---:|---:|---|
| 已打开串口，主机还没发 | 41 | 0 / 465 | — |
| 读到 A | 42 | 1 / 465 | `0x41` |
| 读到回车 | 43 | 2 / 465 | `0x0d` |

第二轮用同一内核重新启动并接上 GDB。下面四行对应第一个字符。两个实验回答不同的问题：计数和用户态读取说明普通运行收到了什么；断点则让我们知道 8250 收到这个字符之前，内核经过了哪个入口、领取了哪个身份。

```text
imsic_handle_irq scause=0x8000000000000009
kernel stopei claim returned 0x20002, EIID=2
serial8250_interrupt virq=11
uart_insert_char lsr=0x61 byte=0x41
```

自己复查时，在 QEMU 上使用 `-M virt,aia=aplic-imsic -accel tcg -smp 1`，准备带 `CONFIG_RISCV_APLIC_MSI`、`CONFIG_RISCV_IMSIC` 和 8250 设备树驱动的内核。先在 `/proc/interrupts` 找行尾的 `ttyS0`，从左往右读 **Linux IRQ、累计次数、控制器、控制器源号**，再把这一行与 `/proc/tty/driver/serial` 的 `rx` 对照。要复核那个在 `/proc` 里看不到的 EIID，再用附件里的 monitor 命令查 TARGET，用匹配内核的 `System.map` 设断点。附件给出了这次使用的内核包、固件、启动命令和两个字符的记录。[复查材料、打包命令和两轮实录](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/qemu-route.txt) · [这次运行的访客 /init 脚本](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/guest-init.txt)

再回头看开头的疑问，设备树里的 **10** 是 `TARGET[10]` 的下标，也是 `/proc/interrupts` 中紧跟控制器名称的源号；**9** 去 hart 的 `scause` 找；**2** 去 IMSIC 的领取结果找；**11** 去 8250 的入口参数找。要找字母 **A**，去读 UART。调串口时我会把这五个位置写在同一张纸上：换块板子还能照着找，纸上的数则让新现场自己填。

文中 Linux C 代码按所链行号摘自稳定树 v6.12.119。IMSIC 和 APLIC 文件署名 Western Digital 与 Ventana Micro Systems（GPL-2.0），8250 文件保留 Russell King 等原作者署名（GPL-2.0-or-later）。[Linux 的许可文本](https://github.com/gregkh/linux/blob/v6.12.119/LICENSES/preferred/GPL-2.0)
