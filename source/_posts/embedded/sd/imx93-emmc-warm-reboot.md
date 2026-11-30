---
title: "i.MX93 从 eMMC 重启时，U-Boot 的两条告警意味着什么"
date: 2026-11-30
updated: 2026-11-30
description: "从串口里两次文件读取的字节数，到 Linux 挂载的根分区，复盘 FRDM-i.MX93 的一次 eMMC 热重启。"
categories: ["嵌入式开发", "SD"]
tags: ["milestone", "emmc", "u-boot", "linux", "imx93"]
toc: true
max_depth: 3
permalink: 2026/11/30/imx93-emmc-warm-reboot/
---

9 月 14 日，给 FRDM-i.MX93 做了一次很小的验证：通过 SSH 执行 `reboot`，人不按键，也不通过网络再送一遍内核，让板子按当前配置自己启动。先开串口采集，再下重启命令。SSH 能重新连上是好消息，但回答不了“这次到底从哪里启动”。

最容易让人停下来的，是 U-Boot 打出的 `bad CRC` 和 `No boot file defined`。把后面的几行读完，结论就不同了。

## 第一条告警出现在读环境时

```text
Loading Environment from MMC... Reading from MMC(0)... *** Warning - bad CRC, using default environment
```

这一行说得相当具体：U-Boot 从 MMC 读保存的环境，校验没有通过，于是采用默认环境。此时它还没有报出内核文件的读取结果。只据这行去重写 Image，会把环境区和装内核的文件系统混到一块。

当时没有在倒计时中打断启动，也没有保存环境。继续看串口，常规启动扫描没选到可用入口，随后转入板级 BSP 的启动命令。下面是按顺序节选的输出。

```text
Running BSP bootcmd ...
mmc0(part 0) is current device
** No boot file defined **
35371520 bytes read in 138 ms (244.4 MiB/s)
Booting from mmc ...
47912 bytes read in 14 ms (3.3 MiB/s)
Starting kernel ...
```

第二条告警出现在尝试加载启动脚本的阶段。接下来的两次读都有明确的字节数，随后控制权交给了内核。未找到启动脚本，与后续按默认配置加载内核和设备树，是这块板上的两个步骤。

## `part 0`、分区 1 和分区 2 都出现了

这几个数字分别属于不同的编号体系。`mmc0(part 0) is current device` 中的 `part 0` 是这次选择的 eMMC 硬件用户区。U-Boot 仍然可以在该区域内按分区表选择第 1 个分区读取文件。Linux 起来之后，启动文件和根文件系统各有自己的分区。[U-Boot 的 MMC 命令与硬件分区](https://docs.u-boot.org/en/v2025.04/usage/cmd/mmc.html)

| 要核对的东西 | 板上对应位置 | 本次观察 |
|---|---|---|
| 内核 Image | `mmcblk0p1` 上的 `Image` | 文件 35,371,520 B，对上 U-Boot 第一次读取 |
| 板级设备树 | 同一启动分区的 `imx93-11x11-frdm.dtb` | 文件 47,912 B，对上第二次读取 |
| 根文件系统 | `/dev/mmcblk0p2` | 串口报告 `VFS: Mounted root (ext4 filesystem) on device 179:2.`，登录后可见 ext4 读写挂载 |

启动日志里的两条读操作没有把文件名都打印出来。这里的对应关系来自三处：板上 U-Boot 的默认加载配置、串口记录的顺序，以及 Linux 登录后核对的文件长度。只匹配一个字节数不足以辨认镜像内容，对这次“走了哪条启动路径”的问题，三处记录已经能相互印证。

## SSH 回来以后

SSH 恢复后，可在板子的 shell 里分别查运行的内核、实际根挂载和服务状态。几个命令都是读取当前状态。

```sh
uname -r
cat /proc/cmdline
findmnt -no SOURCE,FSTYPE,OPTIONS /
systemctl --failed --no-pager
ls -ld "/lib/modules/$(uname -r)"
```

现场记录中，运行的内核是 6.6.36 的板级构建，根文件系统可读写，systemd 报告 0 个失败单元。最后一项却没有通过：文件系统里缺这个内核 release 对应的模块目录。因此可以记录“现有 eMMC 的内核、设备树、根分区能走通一次软件重启”；要把这套镜像交付给需要动态加载驱动的使用者，配套模块仍要补齐。

这份记录只有一次 `reboot`。板子一直有电，启动环境的 CRC 告警也还在。等要回答“完全断电后能否自行恢复”时，得另外留一份从重新上电开始的串口记录。
