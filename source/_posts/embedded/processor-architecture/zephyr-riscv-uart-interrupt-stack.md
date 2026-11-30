---
title: "敲下 A 以后：跟读 Zephyr 的 RISC-V 串口中断软件栈"
date: 2026-11-30 14:28:00
description: "在 QEMU 上给 Zephyr 的 echo_bot 发一个 A 和一个回车，从设备树、trap 入口和 PLIC 的两级分派，一直跟到串口回调与被唤醒的线程。"
categories: [嵌入式开发, 处理器架构]
tags: [zephyr, risc-v, plic, uart, interrupts, rtos, code-analysis]
permalink: 2026/11/30/zephyr-riscv-uart-interrupt-stack/
toc: true
---

往串口发一个 `A`，等半秒，屏幕安安静静。再发一个回车，板子回了 `Echo: A`。如果你正调一款新串口驱动，看到第一个字符没有回显，很可能先去查中断使能。可在这次运行里，回车到来之前，驱动就已经取走了 `A`。

这次用的是开源实时操作系统 **Zephyr v4.2.0**、`qemu_riscv64` 单 hart 配置和官方的 `echo_bot` 样例。硬件由 QEMU 6.2.0 模拟。前一篇认识了 RISC-V 的硬件线程 hart，以及程序怎样通过 trap 进入处理代码。这块虚拟板用的是传统的**平台级中断控制器**（Platform-Level Interrupt Controller，简称 PLIC）。UART 中断线接到 PLIC，PLIC 通知 hart 0，运行在 M 态的 Zephyr 再去问 PLIC 是谁举了手。前文的 APLIC、IMSIC 和 EIID 属于另一条硬件路线。[RISC-V 架构入门](/2026/11/30/riscv-architecture-interrupt-basics/) · [Zephyr v4.2.0 源码](https://github.com/zephyrproject-rtos/zephyr/releases/tag/v4.2.0)

![串口接收、hart 的 trap、PLIC 的两级软件分派、驱动回调和回显线程的先后关系](zephyr-riscv-uart-interrupt-stack/uart-irq-stack.svg)

[打开原尺寸路径图](/2026/11/30/zephyr-riscv-uart-interrupt-stack/uart-irq-stack.svg)

## 启动前，Zephyr 怎么知道串口接在哪里？

从应用倒过来找最省事。`echo_bot` 用 `DT_CHOSEN(zephyr_shell_uart)` 选设备，再用 `DEVICE_DT_GET` 拿到驱动实例。板级设备树把 `zephyr,shell-uart` 指向 `uart0`。这个名字只是板子指定的串口，即使关掉交互式 shell，应用照样可以使用它。[样例选用的设备](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L14-L21) · [板级设备树](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/boards/qemu/riscv64/qemu_riscv64.dts#L6-L18)

沿 `uart0` 找到公共设备树，有三处关系值得抄下来。

| 描述 | 对这块板意味着什么 |
|---|---|
| `compatible = "ns16550"`，基址 `0x10000000` | Zephyr 使用 NS16550 串口驱动。接收数据寄存器和中断状态寄存器都在这组外设寄存器里。 |
| `interrupt-parent = <&plic>`，`interrupts = <0x0a 1>` | 串口连 PLIC 的 **源 10**。按该控制器的 binding，第二个字段 **1 是优先级**。 |
| PLIC 的上游接到 hart 0 的本地中断控制器 | 本例走机器态外部中断，对应 hart 看到的**原因码 11**。UART 和其他接在同一 PLIC 下的外设可以共用这个入口。 |

这也解释了为什么在两份文档里查“UART 的 IRQ”能查出不同的数。画板的人关心哪根线接到了 PLIC，写 trap 入口的人先看到 CPU 报的中断类别。要把两者连起来，就要读控制器驱动。[UART 连线](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/dts/riscv/qemu/virt-riscv.dtsi#L27-L34) · [PLIC 到 hart 的连线](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/dts/riscv/qemu/virt-riscv.dtsi#L164-L181) · [PLIC binding 的中断字段](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/dts/bindings/interrupt-controller/riscv%2Cplic0.yaml)

## 驱动接线和应用注册回调，是两次不同的登记

系统启动会用到两个 `IRQ_CONNECT`。PLIC 驱动把机器态外部中断接到自己的 `plic_irq_handler`。再看 NS16550 驱动，下面四行摘自串口实例的初始化宏。行尾的反斜杠是 C 宏的续行符。[uart_ns16550.c，第 1821～1824 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1821-L1824)

```c
		IRQ_CONNECT(DT_INST_IRQN(n), DT_INST_IRQ(n, priority),	      \
			    uart_ns16550_isr, DEVICE_DT_INST_GET(n),	      \
			    UART_NS16550_IRQ_FLAGS(n));			      \
		irq_enable(DT_INST_IRQN(n));                                  \
```

把第三个参数和第四个参数一起读，这个串口的中断服务程序（ISR）是 `uart_ns16550_isr`，调用时传给它的参数是串口设备实例。虽然 `IRQ_CONNECT` 出现在初始化函数里，内核构建时就会把函数和参数登记进软件 ISR 表。启动时才设置硬件优先级，并在紧接着的 `irq_enable` 里放行 PLIC 的这一条输入。[RISC-V 的 IRQ_CONNECT 实现](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/include/zephyr/arch/riscv/irq.h#L71-L76) · [PLIC 注册父中断](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/interrupt_controller/intc_plic.c#L895-L907)

稍后样例进入 `main()`，才做第二次登记。它通过 `uart_irq_callback_user_data_set()` 把自己的 `serial_cb` 交给串口驱动，然后调用 `uart_irq_rx_enable()` 打开 **UART 自己**的接收中断。前者变成驱动实例里保存的一个回调指针，后者会写 UART 的 IER 寄存器。于是硬件接线和应用逻辑可以各管一段：换一个按二进制帧收包的应用，处理函数可以另写，原来的串口中断接线还可以沿用。[样例如何注册回调和开启 RX](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L78-L98) · [驱动保存并调用回调](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1258-L1285) · [IER 接收使能](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1130-L1138)

## 字符到了，为什么要查两次表？

断在 `plic_irq_handler` 入口，这次读到的 `mcause` 是 `0x800000000000000b`。在这个 RV64 配置里，最高位为 1 表示中断，余下的 `0xb` 等于 11。**到这一步，hart 还不知道发起者是串口。**

**先按 11 找控制器。** 这次构建采用直接 trap 入口，`mtvec` 指向 `_isr_wrapper`。汇编入口保存现场，识别出中断，最外层进入 IRQ 栈。下面是入口末段的 RISC-V 汇编，走到这里时，寄存器 `a0` 里装着原因码 11。[设置 trap 入口](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/soc/common/riscv-privileged/vector.S#L95-L111) · [isr.S，第 653～664 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/arch/riscv/core/isr.S#L653-L664)

```asm
	la t0, _sw_isr_table
	slli a0, a0, (RV_REGSHIFT + 1)
	add t0, t0, a0

	/* Load argument in a0 register */
	lr a0, 0(t0)

	/* Load ISR function address in register t1 */
	lr t1, RV_REGSIZE(t0)

	/* Call ISR function */
	jalr ra, t1, 0
```

第一行取出软件 ISR 表的基址。一个表项里有两个机器字，前一个存参数，后一个存函数地址。RV64 上这两项各占 8 字节，所以左移得到的偏移量是 `11 × 16`。随后两个 `lr` 是 Zephyr 的加载宏，在这个构建中展开为 `ld` 指令。等到最后一行间接调用时，`t1` 指向 `plic_irq_handler`，`a0` 已经换成 PLIC 设备实例。[RV64 的寄存器加载宏](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/arch/riscv/core/asm_macros.inc#L9-L14)

**再按 10 找外设。** 进入 `plic_irq_handler` 后，驱动执行 `const uint32_t local_irq = sys_read32(claim_complete_addr);` 读取 claim 寄存器。这次读回 10，同时就把这笔请求领走了。断点观察时可以看驱动保存的源号，再读一次 claim 会尝试领取下一笔。接下来驱动检查源号，再走下面两行 C。[读取并保存源号，第 489～530 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/interrupt_controller/intc_plic.c#L489-L530) · [intc_plic.c，第 552～553 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/interrupt_controller/intc_plic.c#L552-L553)

```c
	ite = &config->isr_table[local_irq];
	ite->isr(ite->arg);
```

`config->isr_table` 指向这颗 PLIC 对应的子表。下标 10 找到这一笔请求的串口 ISR，传给它的 `ite->arg` 正是刚才 `IRQ_CONNECT` 留下的串口设备实例。

如果自己翻生成文件，还会碰到 **22** 和 **0xB0B**。这四个数在同一笔中断里各有用处。

| 现场或构建中看到的数 | 怎样得出 | 谁用它 |
|---|---|---|
| 11 | hart 的机器态外部中断原因码 | 汇编入口查全局表槽 11，进入 PLIC 驱动 |
| 10 | PLIC 读 claim 返回的局部源号 | PLIC 驱动查子表，处理后把 10 写回 complete |
| 22 | 本构建给 PLIC 子表的起点是 12，`12 + 10 = 22` | 对照本次生成的 ISR 表和 ELF，槽 22 指向 NS16550 的 ISR |
| `0xB0B` | 一级占 8 位，`((10 + 1) << 8) \| 11` | Zephyr 的多级 IRQ 编码，同时保留父号和子号，供连接和使能等接口使用 |

子号加一，是为了给“没有第二级”留下全零字段。编译器和构建工具会按这块板的配置生成表项。换到另一块板，就值得重新查一次 `zephyr/.config` 和 `zephyr/isr_tables.c`，尤其别拿编码后的 2827 直接当数组下标。[多级 IRQ 编码](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/include/zephyr/irq_multilevel.h#L125-L145) · [虚拟 SoC 的表偏移配置](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/soc/qemu/virt_riscv/Kconfig.defconfig#L13-L26) · [ISR 表生成器](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/scripts/build/gen_isr_tables.py#L193-L221)

## 中断已经到了，为什么还没有回显？

串口 ISR 取到设备实例，检查它有没有登记过回调。本例执行的那一行是 `dev_data->cb(dev, dev_data->cb_data);`。现在轮到应用的 `serial_cb`，它仍在**中断上下文**里。它先用 `uart_irq_update()` 把 UART 的 IIR（中断标识寄存器）读入驱动缓存，再用 `uart_irq_rx_ready()` 判断接收状态。两步都通过，才进入下面这段完整的读 FIFO 循环。[驱动调用回调，第 1278～1285 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1278-L1285) · [echo_bot 的 main.c，第 43～58 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L43-L58)

```c
	/* read until FIFO empty */
	while (uart_fifo_read(uart_dev, &c, 1) == 1) {
		if ((c == '\n' || c == '\r') && rx_buf_pos > 0) {
			/* terminate string */
			rx_buf[rx_buf_pos] = '\0';

			/* if queue is full, message is silently dropped */
			k_msgq_put(&uart_msgq, &rx_buf, K_NO_WAIT);

			/* reset the buffer (it was copied to the msgq) */
			rx_buf_pos = 0;
		} else if (rx_buf_pos < (sizeof(rx_buf) - 1)) {
			rx_buf[rx_buf_pos++] = c;
		}
		/* else: characters beyond buffer size are dropped */
	}
```

顺着字符 `A` 走一次。`uart_fifo_read(..., &c, 1)` 每次请求一个字节，底层检查线路状态，读接收寄存器，这才把 `0x41` 从 **UART FIFO** 交到软件手里。它既非换行也非回车，于是走进 `else if`，写入 **rx_buf**。等第二个字符回车到来，`rx_buf_pos` 已经是 1，代码给字符串补上结束符，用 `k_msgq_put` 把整行复制到 **uart_msgq**，然后复用接收缓冲区。`K_NO_WAIT` 表示回调不会睡眠等空位，若队列已满，样例会丢掉这一行。[驱动缓存 IIR](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1239-L1249) · [驱动读取接收数据寄存器](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L531-L540)

发回屏幕的三次 `print_uart` 在主线程里。只输入 `A` 时，消息队列还是空的，`K_FOREVER` 让线程一直等。回车使完整的一行入队，线程得到运行机会后，才通过 `uart_poll_out` 逐字符发送。[main.c，第 64～70 行的打印函数](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L64-L70) · [第 101～105 行的主线程循环](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L101-L105)

```c
	while (k_msgq_get(&uart_msgq, &tx_buf, K_FOREVER) == 0) {
		print_uart("Echo: ");
		print_uart(tx_buf);
		print_uart("\r\n");
	}
```

回调返回后，这块板的 PLIC 驱动向 claim/complete 寄存器写回 **10**，结束这次服务。离开最外层中断时，内核有机会重新调度，汇编恢复将要运行的线程现场并执行 `mret`。所以“字符已经从硬件取走”“中断已经完成”“主线程已经打印”是三个可分别观察的时刻。[PLIC 的完成操作](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/interrupt_controller/intc_plic.c#L551-L567) · [RISC-V 返回路径](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/arch/riscv/core/isr.S#L672-L812)

## 在 QEMU 上复查这两个字符

本次编译的是上游原样的 `samples/drivers/uart/echo_bot`。为了让串口输出只来自样例，另加了一份配置。已有 Zephyr v4.2.0 工作区、适配工具链和 QEMU 的读者，可以在 Zephyr 仓库根目录用同样的配置构建。

```sh
cat > /tmp/echo-uart-only.conf <<'CONF'
CONFIG_CONSOLE=n
CONFIG_UART_CONSOLE=n
CONFIG_SHELL=n
CONFIG_LOG=n
CONFIG_BOOT_BANNER=n
CONF

west build -b qemu_riscv64 -d build/irq-echo samples/drivers/uart/echo_bot -- \
  -DEXTRA_CONF_FILE=/tmp/echo-uart-only.conf
qemu-system-riscv64 -machine virt -cpu rv64 -smp 1 -m 256 -bios none \
  -kernel build/irq-echo/zephyr/zephyr.elf -display none -monitor none \
  -serial stdio -net none
```

看到输入提示后，先送 `A`，停一下，再送回车。本次用管道分两次发送，排除了终端本地回显的干扰。

| QEMU 收到的输入 | UART 模型留下的寄存器记录 | 样例的串口输出 |
|---|---|---|
| `41`（A） | 读 IIR 得 `0xcc`，随后从接收寄存器读出 `0x41` | 之后观察 0.5 秒，没有输出 |
| `0d`（回车） | 又读到 IIR 为 `0xcc`，这次取出的数据是 `0x0d` | `Echo: A\r\n` |

这里还有个和入门示意图不同的细节。这个版本的驱动设置的是 **8 字节接收门限**，初始化时模型记录到 FCR 写入 `0x87`。前后两个单字节都没凑满八个。模型返回的 `0xcc` 中，低四位 `0x0c` 表示接收字符超时。NS16550 驱动用 `0x06` 作原因掩码，`0xcc & 0x06 = 0x04`，因此把这次超时也识别为可读，进而取走那个孤立的字符。这是 **UART 硬件模型的接收超时**，和脚本等半秒看有没有输出是两回事。[Zephyr 的 FIFO 配置](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L699-L709) · [驱动判定 RX ready](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1165-L1174) · [QEMU 6.2.0 的串口中断模型](https://github.com/qemu/qemu/blob/v6.2.0/hw/char/serial.c#L108-L132)

串口输出和 UART trace 来自普通运行。另一次用同一个 ELF 在 GDB 断点核对，PLIC 入口的 `mcause` 两次都是 `0x800000000000000b`，进入 NS16550 的 ISR 后，驱动保存的 PLIC 源号两次都是 10，也都走到了 `serial_cb`。第二次刚进入回调时，`rx_buf_pos = 1`，`rx_buf[0] = 0x41`。回调还没读回车，先前的 A 已经在应用缓冲区里了。整个过程运行在模拟器上。[查看本次串口、寄存器与断点记录节选](/2026/11/30/zephyr-riscv-uart-interrupt-stack/qemu-observations.txt)

下次只看到“串口没回显”，我会先看接收寄存器里的字节有没有被读走。若还留在 FIFO，就沿中断使能、PLIC 和驱动回调查。若字节已经到了 `rx_buf`，下一步看行结束符和消息队列。这一次，半秒钟的安静恰好说明了样例在等什么。

同样让串口收到一个字符，换到采用 APLIC 和 IMSIC 的 Linux 系统，处理外部中断的入口和领取源号的方式都会变。可以把两条路径对照着读。[跟读 Linux 的 APLIC、IMSIC 和串口中断](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/)

文中 C 与汇编摘自 Zephyr v4.2.0，代码块按所标行号连续摘录。串口驱动版权归 Wind River Systems, Inc.（2010、2012–2015）和 Intel Corp.（2020–2023）。trap 入口归 Jean-Paul Etienne（2016）、Foundries.io Ltd（2018）和 BayLibre, SAS（2020）。PLIC 驱动归 Jean-Paul Etienne（2017）和 Meta（2023），Antmicro 于 2018 年贡献。`echo_bot` 归 Libre Solar Technologies GmbH（2022）。这些源文件均使用 Apache-2.0 许可证。[上游许可证全文](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/LICENSE)
