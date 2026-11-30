---
title: "Zephyr 已经收到了 A，为什么按回车才回复？"
date: 2026-11-30 14:28:00
description: "给虚拟板发一个 A，为什么按下回车才看到回复？先看串口把字节存到了哪里，再沿 Zephyr 的源码找出处理这两个字符的函数。"
categories: [嵌入式开发, 处理器架构]
tags: [zephyr, risc-v, plic, uart, interrupts, rtos, code-analysis]
permalink: 2026/11/30/zephyr-riscv-uart-interrupt-stack/
toc: true
---

我从电脑往虚拟板的串口发了一个 `A`，等了半秒，屏幕上一点动静也没有。再发一个回车，才看到板子回的 `Echo: A`。这半秒里，`A` 到底还在串口里，还是程序早就收到了？

板上跑着一个按行回复的小程序，叫 `echo_bot`。串口会把收到的字节暂存在硬件里，然后通知处理器来取。程序取出 `A`，存进正在写的那一行。假如我接着输入 `B`，它还可以在后面接着写。按下回车，程序才知道这一行写完了，可以交给负责发送的主线程。它在最前面加上 `Echo: `，把这行字发回电脑。

怎么知道 `A` 已经走到了哪儿？我用调试器在处理第二个字符的函数入口停下。回车还没读，内存里存这行字的地方已经有了 1 个字节，值是 `0x41`，正是 `A`。那半秒里程序确实已经收到了字母，回车决定它什么时候回复。[串口与断点记录节选](/2026/11/30/zephyr-riscv-uart-interrupt-stack/qemu-observations.txt)

图里有两条线索。处理器先收到一个外设需要处理的信号，问中断控制器是哪一个外设，再调用串口驱动。**通知走中断线，字符留在串口里等驱动读。** 本次用 QEMU 6.2.0 模拟 RISC-V 板，板里运行的是实时操作系统 Zephyr v4.2.0 的官方样例。[RISC-V 架构入门](/2026/11/30/riscv-architecture-interrupt-basics/) · [Zephyr v4.2.0 源码](https://github.com/zephyrproject-rtos/zephyr/releases/tag/v4.2.0)

![串口接收、hart 的 trap、PLIC 的两级软件分派、驱动回调和回显线程的先后关系](zephyr-riscv-uart-interrupt-stack/uart-irq-stack.svg)

[打开原尺寸路径图](/2026/11/30/zephyr-riscv-uart-interrupt-stack/uart-irq-stack.svg)

## 一个函数收字符，另一个函数等整行

样例把 `serial_cb` 这个函数交给串口驱动，约好有数据可读时由驱动通知它来处理。这种预先交给别人的函数叫**回调**。在驱动里，调用已登记回调的原文是 `dev_data->cb(dev, dev_data->cb_data);`。回调也就跟着驱动在中断处理期间执行。

回调先用 `uart_irq_update()` 读一次 UART（串口硬件）的中断标识寄存器 IIR，把状态保存下来。接着 `uart_irq_rx_ready()` 检查这次是否有接收数据。下面这段是它真正读字符的地方。可以先找两行，存下普通字符的 `rx_buf[rx_buf_pos++] = c`，以及把整行交出去的 `k_msgq_put`。[驱动调用回调，第 1278～1285 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1278-L1285) · [echo_bot 的 main.c，第 43～58 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L43-L58)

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

第一次，`uart_fifo_read` 从串口取出 `A`。`FIFO` 就是那块按先后顺序存放字节的硬件缓冲区。这里只请求一个字节，循环会一直读到没有数据。因为 `A` 是普通字符，程序走到 `else if`，把它写进内存里的 `rx_buf[0]`。此时 `rx_buf_pos` 变成 1，表示下一个字符该写在哪里。

第二次，读出来的是回车。此时已有内容，`if` 条件成立，程序在 `A` 后面补上 C 字符串的结束符，再把这一行复制到消息队列 `uart_msgq` 里。接收缓冲区随即可以从头写下一行。换行符也能结束已有内容的一行。这里用 `K_NO_WAIT`，因为正在处理中断，不能停下来等队列腾位置。队列若满，样例会丢掉这一行。[驱动缓存 IIR](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1239-L1249) · [驱动读取接收数据寄存器](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L531-L540)

屏幕上的 `Echo: ` 是在哪里加的？看主线程的这几行。它在 `k_msgq_get` 等消息队列送来一整行，`K_FOREVER` 允许它一直睡着。只收到 `A` 时没有东西可取。回车让一行进入队列，等线程得到运行机会，才会执行三次 `print_uart`，由里面的 `uart_poll_out` 把前缀、正文和换行逐字符发回去。[main.c，第 64～70 行的打印函数](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L64-L70) · [第 101～105 行的主线程循环](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L101-L105)

```c
	while (k_msgq_get(&uart_msgq, &tx_buf, K_FOREVER) == 0) {
		print_uart("Echo: ");
		print_uart(tx_buf);
		print_uart("\r\n");
	}
```

## 处理器怎么知道该去读哪个串口？

刚才说驱动会通知回调，驱动自己又是怎么知道有事的？本次 `qemu_riscv64` 只运行一个硬件线程。RISC-V 把这样一个能独立执行指令的单元叫作 **hart**，这里用的是 hart 0。串口拉起中断线后，由**平台级中断控制器**（Platform-Level Interrupt Controller，PLIC）通知 hart 0。处理器暂时离开手头的程序，转到系统指定的入口执行，这个转入处理代码的过程叫 trap。本例 Zephyr 在机器态（M 态）处理中断。

要把这条线与代码对上，可以先看设备树。它是一份硬件说明，写着板上有什么设备、各自连到哪里。`echo_bot` 用 `DT_CHOSEN(zephyr_shell_uart)` 找到板子指定的串口，再用 `DEVICE_DT_GET` 取得驱动实例。板级设备树里 `zephyr,shell-uart` 指向 `uart0`，即使关闭交互式 shell，这个指向也照样有效。[样例选用的设备](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L14-L21) · [板级设备树](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/boards/qemu/riscv64/qemu_riscv64.dts#L6-L18)

沿着 `uart0` 这条记录往下查，可以找到驱动读字节的地址，也能找到中断从哪里来。

| 描述 | 对这块板意味着什么 |
|---|---|
| `compatible = "ns16550"`，基址 `0x10000000` | Zephyr 使用 NS16550 串口驱动。接收数据寄存器和中断状态寄存器都在这组外设寄存器里。 |
| `interrupt-parent = <&plic>`，`interrupts = <0x0a 1>` | 串口连 PLIC 的 **源 10**。按照这个控制器在设备树中约定的格式，第二个字段 **1 是优先级**。 |
| PLIC 的上游接到 hart 0 的本地中断控制器 | 本例走机器态外部中断，对应 hart 看到的**原因码 11**。UART 和其他接在同一 PLIC 下的外设可以共用这个入口。 |

这里已经出现两个数。**10** 表示串口接在控制器的哪一路，**11** 表示处理器收到了哪一类中断。在 hart 看来，几个外设都能产生同一种外部中断，还得再问 PLIC 才能找到具体设备。[UART 连线](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/dts/riscv/qemu/virt-riscv.dtsi#L27-L34) · [PLIC 到 hart 的连线](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/dts/riscv/qemu/virt-riscv.dtsi#L164-L181) · [PLIC binding 的中断字段](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/dts/bindings/interrupt-controller/riscv%2Cplic0.yaml)

## 通知来了，Zephyr 该调用哪个函数？

要让一次通知找到 `serial_cb`，沿途得有人负责接。Zephyr 用两个 `IRQ_CONNECT` 登记硬件中断的处理函数。第一处在 PLIC 驱动里，机器态外部中断交给 `plic_irq_handler`。第二处在 NS16550 串口驱动里，就是下面这四行。行尾的反斜杠表示下一行还属于同一个 C 宏。[uart_ns16550.c，第 1821～1824 行](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1821-L1824)

```c
		IRQ_CONNECT(DT_INST_IRQN(n), DT_INST_IRQ(n, priority),	      \
			    uart_ns16550_isr, DEVICE_DT_INST_GET(n),	      \
			    UART_NS16550_IRQ_FLAGS(n));			      \
		irq_enable(DT_INST_IRQN(n));                                  \
```

把第三个参数和第四个参数一起读，这个串口的中断服务程序（ISR）是 `uart_ns16550_isr`，调用时传给它的参数是串口设备实例。虽然 `IRQ_CONNECT` 出现在初始化函数里，内核构建时就会把函数和参数登记进软件 ISR 表。启动时才设置硬件优先级，并在紧接着的 `irq_enable` 里放行 PLIC 的这一条输入。[RISC-V 的 IRQ_CONNECT 实现](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/include/zephyr/arch/riscv/irq.h#L71-L76) · [PLIC 注册父中断](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/interrupt_controller/intc_plic.c#L895-L907)

系统备好这两级处理函数，样例进入 `main()` 后，才轮到应用登记前面读过的回调。它通过 `uart_irq_callback_user_data_set()` 把自己的 `serial_cb` 交给串口驱动，然后调用 `uart_irq_rx_enable()` 打开 **UART 自己**的接收中断。前者变成驱动实例里保存的一个回调指针，后者会写 UART 的 IER 寄存器。这样，换一款收到每个字符就回复的应用，只需改回调和发送逻辑，同一条串口中断线路还可以照常使用。[样例如何注册回调和开启 RX](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/samples/drivers/uart/echo_bot/src/main.c#L78-L98) · [驱动保存并调用回调](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1258-L1285) · [IER 接收使能](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1130-L1138)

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

`config->isr_table` 指向这颗 PLIC 对应的子表。下标 10 找到串口 ISR，传入的 `ite->arg` 是刚才 `IRQ_CONNECT` 登记的串口设备实例。接下来就走到前面读过的回调。驱动调用 `serial_cb`，它从 FIFO 取走这次到达的字符。

回调返回后，这块板的 PLIC 驱动向 claim/complete 寄存器写回 **10**，结束这次服务。离开最外层中断时，内核有机会重新调度，汇编恢复将要运行的线程现场并执行 `mret`。在第一次中断里，回调已取走 `A`，PLIC 也已完成这次服务。这时队列里仍没有一整行，发回显的线程还在等。[PLIC 的完成操作](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/interrupt_controller/intc_plic.c#L551-L567) · [RISC-V 返回路径](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/arch/riscv/core/isr.S#L672-L812)

### 在生成的 ISR 表里，为什么又看见 22？

如果对照这次构建生成的文件，源 10 的处理函数在整张表的第 22 号槽。给 Zephyr 传中断号时，用的又是 `0xB0B`。这几个数分别出现在处理器、控制器和构建文件里。

| 现场或构建中看到的数 | 怎样得出 | 谁用它 |
|---|---|---|
| 11 | hart 的机器态外部中断原因码 | 汇编入口查全局表槽 11，进入 PLIC 驱动 |
| 10 | PLIC 读 claim 返回的局部源号 | PLIC 驱动查子表，处理后把 10 写回 complete |
| 22 | 本构建给 PLIC 子表的起点是 12，`12 + 10 = 22` | 对照本次生成的 ISR 表和 ELF，槽 22 指向 NS16550 的 ISR |
| `0xB0B` | 一级占 8 位，`((10 + 1) << 8) \| 11` | Zephyr 的多级 IRQ 编码，同时保留父号和子号，供连接和使能等接口使用 |

子号加一，是为了给“没有第二级”留下全零字段。编译器和构建工具会按这块板的配置生成表项。换到另一块板，就值得重新查一次 `zephyr/.config` 和 `zephyr/isr_tables.c`，尤其别拿编码后的 2827 直接当数组下标。[多级 IRQ 编码](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/include/zephyr/irq_multilevel.h#L125-L145) · [虚拟 SoC 的表偏移配置](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/soc/qemu/virt_riscv/Kconfig.defconfig#L13-L26) · [ISR 表生成器](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/scripts/build/gen_isr_tables.py#L193-L221)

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

只发一个字符，为什么串口也会通知处理器？这个版本的驱动把正常接收的**门限设为 8 字节**，初始化时模型记录到 FCR 写入 `0x87`。这次是分开发两个单字节，哪一次都没有攒够八个。串口还有一种通知条件。如果里面已经存了数据，隔了一段时间还没被取走，它也会通知驱动来读。模型返回的 `0xcc` 中，低四位 `0x0c` 表示接收字符超时。NS16550 驱动用 `0x06` 作原因掩码，`0xcc & 0x06 = 0x04`，因此把这次超时也识别为可读，进而取走那个孤立的字符。前面说的半秒，是电脑在发出 `A` 后观察串口输出的时间。`0xcc` 记录的则是 UART 硬件模型自身的接收超时。[Zephyr 的 FIFO 配置](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L699-L709) · [驱动判定 RX ready](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/serial/uart_ns16550.c#L1165-L1174) · [QEMU 6.2.0 的串口中断模型](https://github.com/qemu/qemu/blob/v6.2.0/hw/char/serial.c#L108-L132)

串口输出和 UART trace 来自普通运行。另一次用同一个 ELF 在 GDB 断点核对，PLIC 入口的 `mcause` 两次都是 `0x800000000000000b`，进入 NS16550 的 ISR 后，驱动保存的 PLIC 源号两次都是 10，也都走到了 `serial_cb`。第二次刚进入回调时，`rx_buf_pos = 1`，`rx_buf[0] = 0x41`。这两个值正是开头用来判断 `A` 去向的证据。[查看本次串口、寄存器与断点记录节选](/2026/11/30/zephyr-riscv-uart-interrupt-stack/qemu-observations.txt)

下次碰到“串口没回显”，我会先看驱动有没有读过接收寄存器。如果字符还留在 FIFO，就沿中断使能、PLIC 和驱动回调查。如果已经能在 `rx_buf` 里找到它，我就去看结束符有没有收到、队列里有没有完整的一行。

同样让串口收到一个字符，换到采用 APLIC 和 IMSIC 的 Linux 系统，处理外部中断的入口和领取源号的方式都会变。可以把两条路径对照着读。[跟读 Linux 的 APLIC、IMSIC 和串口中断](/2026/11/30/linux-riscv-aplic-imsic-uart-interrupt/)

文中 C 与汇编摘自 Zephyr v4.2.0，代码块按所标行号连续摘录。串口驱动版权归 Wind River Systems, Inc.（2010、2012–2015）和 Intel Corp.（2020–2023）。trap 入口归 Jean-Paul Etienne（2016）、Foundries.io Ltd（2018）和 BayLibre, SAS（2020）。PLIC 驱动归 Jean-Paul Etienne（2017）和 Meta（2023），Antmicro 于 2018 年贡献。`echo_bot` 归 Libre Solar Technologies GmbH（2022）。这些源文件均使用 Apache-2.0 许可证。[上游许可证全文](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/LICENSE)
