---
title: "逻辑分析仪凭什么把这八个沿读成 0x5A？"
date: 2026-12-01 10:00:00
description: "用一份公开的 SPI 波形，手算八个采样沿，再沿 DecodeHub 源码追到屏幕和 CSV 上的第一个字节。"
categories: ["嵌入式开发", "测试仪器与协议分析"]
tags: ["code-analysis", "logic-analyzer", "spi", "decodehub"]
permalink: "2026/12/01/decodehub-spi-waveform-to-event/"
toc: true
---

把 SPI 波形放大，时钟线上有八个脉冲，MOSI 一会儿高、一会儿低。打开协议解码，屏幕上多了一行 `M:0x5A S:0x00`。这个 `5A` 从哪儿来？关掉解码，拿八个时钟沿自己算一遍，就能跟软件对账。

我选了 sigrok 收录的一段公开采集，按陆远的《DecodeHub 分层与协议解码器代码研究》找到程序入口，用同一份文件重新取样。下面的图和数字都出自这份采集，在电脑上就能复查。[原始波形](https://github.com/sigrokproject/sigrok-dumps/blob/0ad13477abc959d37fc9a5acbd23901c371c9c76/spi/allmodes/spi_0x5a_cpol0_cpha0_trigger_cs_falling_ok.sr) · [DecodeHub 源码导读](https://github.com/kindresy/kingstvis_decodehub/blob/345eaae9594704996cda58ffbd88dd6f0382463f/docs/code-study/decodehub-code-study.md)

## 先把第一笔传输读出来

图里有四根线。主机在 MOSI 上发数据，同时从 MISO 上读回数据。CLK 告诉两端何时取一位，低有效的片选 CS# 告诉两端这些时钟属于哪次传输。这份采集用 SPI 模式 0：时钟空闲为低，上升沿取值。每个字有八位，高位先传。

![第一段实录波形，CS# 为低时，八个时钟上升沿在 MOSI 依次读到 0、1、0、1、1、0、1、0，MISO 一直为低](decodehub-spi-waveform-to-event/spi-first-word.svg)

把手指放在 CLK 的第一个上升沿，沿虚线向下，MOSI 是低电平，记 0。第二个上升沿，MOSI 已经变高，记 1。特别容易数错的是中间那段高电平。MOSI 一直没变，CLK 却来了两次上升沿，所以要连写两个 1。

| 采样沿 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 时间（µs） | 1.4375 | 2.125 | 2.875 | 3.5625 | 4.3125 | 5.0000 | 5.6875 | 6.4375 |
| MOSI | 0 | 1 | 0 | 1 | 1 | 0 | 1 | 0 |

左四位 `0101` 是十六进制的 5，右四位 `1010` 是 A。反方向同时读了八次，MISO 都是 0，所以屏幕上两个方向分别显示 `5A` 和 `00`。这个 `00` 只说明探针在八个采样沿看见低电平；要说外设返回了哪个寄存器的值，还得知道接了什么器件、主机发的是什么命令。

## 文件里怎样保存八个沿

解码器拿到的文件是 sigrok 的 `.sr` 包。DecodeHub 的 `load_capture()` 先选文件适配器。这个样本的适配器从元数据中读到 16 MHz 采样率，然后从数据块取出 500 个数字采样点。相邻两点隔 62.5 ns，第 23 个采样间隔结束时，时钟由低变高，刚好对应表里的 1.4375 µs。

程序把数字波形记作 `DigitalWave`：记下各通道初始电平，此后只在电平发生变化时，记一笔“时间、变化后的各通道电平”。这份文件的 500 个采样点里一共只要记 54 次变化。想知道第 4.3125 µs 的 MOSI 电平，就找这个时刻或更早的最后一笔记录，读出 MOSI 对应的位。换一种采集文件时，只要适配器还能交出这样的波形，后面的 SPI 算法就能继续工作。[sigrok 文件适配器](https://github.com/kindresy/kingstvis_decodehub/blob/345eaae9594704996cda58ffbd88dd6f0382463f/src/decodehub/acquisition/adapters/sigrok_sr.py)

## 同一个字节，为什么导出了两行

SPI 节点先找 CS# 有效的时间段，再在段内挑选 CLK 的采样沿。每取满八位，就生成一个 `spi.word` 事件，记下双向数值，以及第一位和最后一位的采样时间。片选区间另有一个 `spi.transfer` 事件，可以容纳一个或多个字。[SPI 解码节点](https://github.com/kindresy/kingstvis_decodehub/blob/345eaae9594704996cda58ffbd88dd6f0382463f/src/decodehub/decode/protocols/spi/decode.py)

| 第一笔在 CSV 里的两条记录 | 开始（µs） | 结束（µs） | 怎样读 |
|---|---:|---:|---|
| `spi.transfer` | 0 | 7.625 | 文件一开始 CS# 就已经为低，到 7.625 µs 才释放；这里只能看到采集窗口内的那一段片选 |
| `spi.word` | 1.4375 | 6.4375 | 从第一个上升沿到第八个上升沿，MOSI 列是 `5A`，MISO 列是 `00` |

如果要算八个沿之间的平均时钟周期，用第二行的时间差 5 µs **除以 7**，得到约 0.714 µs。八个沿之间只有七个间隔。若要看主机把片选拉低多久，就得看第一行，并留意起点是否被采集窗口截断。两个问题用的是同一段波形，取的尺子却不同。

导出器直接拿事件的 `t_start`、`t_end` 和协议字段填 CSV。Markdown 表或图上的文字也可以从这些事件生成。遇到数值可疑时，把 CSV 行上的时间移回波形，通常比盯着表格里的十六进制猜原因更快。[事件表与 CSV 导出](https://github.com/kindresy/kingstvis_decodehub/blob/345eaae9594704996cda58ffbd88dd6f0382463f/src/decodehub/render/format.py)

## 在电脑上复算

在 DecodeHub 仓库的 `345eaae` 版本、已安装项目的 Python 环境中，从仓库根目录运行下面这段。通道名取自文件；其余设置沿用节点默认值，即模式 0、8 位、高位先传、低有效片选。

```python
from decodehub.acquisition.service import load_capture
from decodehub.decode.protocols.spi.decode import SpiDecodeNode

capture = load_capture("tests/data/external/spi/spi_0x5a_cpol0_cpha0.sr")
node = SpiDecodeNode()
params = {name: spec.default for name, spec in node.PARAMS.items()}
params.update(clk="CLK", mosi="MOSI", miso="MISO", cs="CS#")
events = node.run({"in": capture.digital}, params)["out"]

word = next(event for event in events if event.kind == "spi.word")
print(f"{word.t_start * 1e6:g}..{word.t_end * 1e6:g} µs  "
      f"MOSI={word.mosi:02X} MISO={word.miso:02X}")
```

这次运行打印了 `1.4375..6.4375 µs  MOSI=5A MISO=00`。我还跑了仓库里的外部波形读取、事件呈现和 I²C/SPI 编解码往返三组测试，共 41 项通过。它们用文件和测试波形检验这条软件路径。实际接线时还有一个小陷阱：把 `01011010` 反过来读，恰好还是 `01011010`。手里只有这个 `5A` 时，连高位先传都没法凭结果确认。想专门检查位序，可以再送一个 `0x96`，倒过来会变成 `0x69`，两种配置一眼就能分开。
