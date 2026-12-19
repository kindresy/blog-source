---
title: "SylicBoot 使用手册"
date: 2026-12-16 10:54:00
categories: [嵌入式开发, 处理器架构, BootROM]
tags: [bootrom, sylicboot, tutorial]
permalink: 2026/12/16/sylicboot-user-guide/
---

SylicBoot 在本机执行 C11 启动核心。虚拟控制器、存储介质和 RAM 由 Mock 提供，程序不会读写本机的物理启动盘。第一次使用建议先跑基础回归，再对比两条启动轨迹，弄清楚何时可以切换备用镜像、何时必须停机。

## 1. 从克隆到第一次启动

准备 Git、Python 3.10 或更高版本，以及支持 C11 的 GCC、Clang、Zig 或 Windows TinyCC。基础回归只依赖 Python 标准库和编译器。命令都从克隆得到的 `sylicboot` 仓库根目录执行。

### Windows PowerShell

以下步骤为项目创建独立 Python 环境，并在其中安装 Zig。如果本机已配置编译器，可以跳过安装 Zig 的命令。用虚拟环境里的解释器运行脚本，无需修改 PowerShell 执行策略。

```powershell
git clone https://github.com/kindresy/sylicboot.git
Set-Location sylicboot
python --version
python -m venv .venv
$py = ".\.venv\Scripts\python.exe"
& $py -m pip install ziglang==0.14.1
& $py -X utf8 tools/run.py --crypto off
if ($LASTEXITCODE -ne 0) { throw "SylicBoot regression failed" }
.\build\replay.exe normal
Start-Process .\build\report\index.html
```

如果只有 `py` 启动器，用 `py -3` 代替前两条 Python 命令中的 `python`。新开 PowerShell 窗口后，在仓库根目录重新设置 `$py` 即可。

### Linux

使用已有的 GCC 或 Clang。以下示例假设系统已提供 `python3` 和 `cc`。

```sh
git clone https://github.com/kindresy/sylicboot.git
cd sylicboot
python3 --version
cc --version
python3 -X utf8 tools/run.py --cc cc --crypto off && ./build/replay normal
```

没有系统编译器时，改用下面的虚拟环境。后续 Python 命令也要使用同一环境。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install ziglang==0.14.1
.venv/bin/python -X utf8 tools/run.py --crypto off && ./build/replay normal
```

用浏览器打开 `build/report/index.html` 即可离线查看轨迹。无桌面环境可以直接读 `build/report/results.json`。已具备依赖时，运行回归不需要联网。

## 2. 判断是否跑通

基础回归成功时，终端应显示五组通过数、可选密码测试的跳过提示以及 **125 passed**。启用真实密码测试后为 **133 passed**。八个回放场景单独运行，不叠加到用例数中。

| 测试集 | 用例数 | 主要问题 | 对应文档 |
| --- | ---: | --- | --- |
| BOOT | 56 | 启动源选择、故障隔离、跨重启升级、控制器时序 | [启动链](/2026/12/16/sylicboot-integration-tests/) |
| FLASH | 24 | JEDEC ID、SFDP、读协议和时钟协商 | [Flash 测试](/2026/12/16/sylicboot-flash-negotiation/) |
| AB | 13 | 启动记录选举、断电恢复、试启动与提交 | [双镜像](/2026/12/16/sylicboot-ab-recovery/) |
| MAC | 18 | 指令格式、权限、循环与延时预算 | [宏指令](/2026/12/16/sylicboot-macro/) |
| DL | 14 | 串口速率协商、USB、分块读取和重传 | [下载协议](/2026/12/16/sylicboot-download/) |
| CR | 8 | 真实摘要、签名、解密与篡改拒绝 | [密码测试](/2026/12/16/sylicboot-crypto/) |

正常启动时，核对最后一行。

```text
result=OK jumps=1 restores=0 host_reads=0 version=10
```

- `result` 是启动核心的结果。回放进程在结果和移交次数都符合场景预期时返回 0。故意制造验签失败的场景也能通过。
- `jumps` 是模拟移交次数，`restores` 是恢复现场次数，`host_reads` 是主机数据请求次数，包含重发。
- `version` 对应启动核心完成加载后记录的镜像版本。验签失败时这里的 0 不代表失败镜像的真实版本。
- 轨迹列依次为步骤、模拟微秒、启动来源、槽位、检查点和状态。自动协商下的 `BUS` 行还包含协议和以 Hz 表示的时钟上限。先出现 `DATA_HASH OK` 说明进入该阶段，紧跟的 `DATA_HASH CORRUPT` 才是该阶段的错误。不要只筛选带 OK 的行。

## 3. 复现常见故障

以下命令在 PowerShell 中运行。Linux 将 `.\build\replay.exe` 换成 `./build/replay`。不传场景名默认运行 `fallback`。

```powershell
.\build\replay.exe flash
.\build\replay.exe fallback
.\build\replay.exe tamper
.\build\replay.exe usb
.\build\replay.exe clock
```

| 场景 | [回放程序](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/examples/replay.c) 设置的条件 | 关键判据 |
| --- | --- | --- |
| `normal` | SPI 有 A 和 B，默认选 A | A 成功移交，版本 10 |
| `flash` | 模拟高速超时和静默读错 | 在 A 槽按 80 → 40 → 8 MHz 重读，末次使用单线，版本 10 |
| `fallback` | 翻转 A 载荷中的一位 | A 摘要不符，恢复一次，B 以版本 11 移交 |
| `tamper` | 翻转 A 头部签名中的一位 | 头部认证失败，停机，不试 B |
| `trial` | 单次请求 B | 直接选 B，版本 11，恢复次数为 0 |
| `rollback` | 最低允许版本为 11，A 版本为 10 | 即使 B 是 11 也停止，零次移交 |
| `usb` | SPI 和 SD 不可用，注入一次数据帧校验错误 | 恢复两次，USB 六次数据请求后以版本 12 移交 |
| `clock` | PLL 前两次锁定超时，允许时钟补丁 | 两次 TIMEOUT 后出现 PATCH、CLOCK OK，最终启动 A |

### A 损坏和 A 验签失败有什么区别

在 HTML 报告中选择“A 损坏，切换至 B”，逐步查看 `DATA_HASH CORRUPT → FALLBACK → RESTORE → SLOT B`。端口仍为 SPI，换槽前恢复 A 对控制器状态的修改。随后切到“头部验签失败”，这次路径是 `HEADER_AUTH SECURITY → CLOSE → HALT`，没有执行镜像宏，也没有切换副本。

若遇到读介质错误，查看 BOOT-09。底层读取失败无法据此断定数据损坏，启动核心会结束当前来源。若关心升级后的冷启动究竟选择哪份镜像，查看 BOOT-30。`trial` 只展示一次试启动，持久选择还取决于运行期健康检查与提交结果。

### 判断是否发生了同槽降级

打开报告的“SPI 降频与单线重读”，找到 `DISCOVER → BI → SLOT A`。启动程序只读一次器件 ID。随后在 `MACROS` 和 `NEGOTIATE` 之后查看三条 `BUS` 记录。

| 时钟上限 | 读法 | 本轮结果 |
| --- | --- | --- |
| 80 MHz | 1-4-4 | `READ TIMEOUT`，清空暂存并恢复接口 |
| 40 MHz | 1-4-4 | 传输成功，但 `DATA_HASH CORRUPT`，恢复接口 |
| 8 MHz | 1-1-1 | 摘要和签名通过，解密后从 A 移交 |

最终应有 `spi_attempts=3 spi_retries=2`。这里的 `restores=0` 只统计切槽与换源的现场恢复，SPI 的两次接口恢复由 `FLASH_RECOVER` 单独记录。整个场景只有一次宏执行，未修改介质上的镜像。可在 [BOOT-43 至 BOOT-56](/2026/12/16/sylicboot-integration-tests/) 检查其他故障判据。

### USB 重传发生在哪一层

`usb` 场景中的两个 `RESTORE` 来自 SPI 和 SD 不可用。USB 读取头部前八字节一次、剩余头部两次、512 字节载荷两次，再加一次 CRC 重发，共六次请求。协议内部的重发不会产生额外换槽。可配合 DL-07 检查重发偏移是否保持不变。

## 4. 控制编译和测试范围

下表中的选项传给 [tools/run.py](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tools/run.py)。在 Linux 上调用 `python3`，在前面的 Windows 虚拟环境中调用 `& $py`。

| 参数 | 用法 |
| --- | --- |
| `--cc` | 指定 PATH 中的编译器名称或可执行文件路径。含空格的路径加引号。只有虚拟环境安装了 `ziglang` 时，省略此选项或传入其中的可执行文件路径。 |
| `--crypto off` | 仅运行 125 项基础用例，适合首次调试。 |
| `--crypto auto` | 默认模式，当前解释器可发现 `cryptography` 时加入 8 项，否则明确跳过。 |
| `--crypto on` | 强制运行密码测试。依赖缺失会失败，适合要求跑齐的流水线。 |
| `--release` | GCC、Clang 和 Zig 以 `-O2` 代替默认的 `-O0`。TinyCC 不应用该切换。 |
| `--cross` | 额外调用 Zig 对启动核心做 AArch64 无标准库链接检查。 |
| `--out build/review` | 在指定目录保存 HTML 和 JSON。相对路径按仓库根目录解析，二进制仍共用 `build/`。 |

显式 `--cc` 优先于环境变量 `CC`。未指定时，脚本依次检查 PATH 中的 `cc`、`clang`、`gcc`、`zig`，最后查找当前 Python 环境中的 `ziglang` 包。TinyCC 需显式指定。若多个编译器共存，指定可执行文件可避免本地与流水线选择不同工具链。

### 真实密码测试和交叉链接

```powershell
& $py -m pip install cryptography
& $py -X utf8 tools/run.py --release --crypto on --cross --out build/review
```

若 Zig 来自虚拟环境而脚本先找到了其他编译器，可按下例显式指定 Zig 的路径。

```powershell
$zig = & $py -c "from pathlib import Path; import ziglang; print(Path(ziglang.__file__).with_name('zig.exe'))"
& $py -X utf8 tools/run.py --cc $zig --cross --crypto on --out build/zig
```

Linux 可以直接在虚拟环境中安装两项依赖。如果已有 `.venv`，跳过第一条命令。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install ziglang==0.14.1 cryptography
.venv/bin/python -X utf8 tools/run.py --cross --crypto on --out build/zig
```

CR 用例通过本机动态库进入 C 启动核心，用临时密钥执行 SHA-256、ECDSA P-256 和 AES-128-CBC。基础套件用可控替身验证流程分支。两套结果都不能证明板上密钥隔离和密码引擎满足要求。

`--cross` 输出 `build/check.elf`，检查 AArch64 ELF 格式、入口符号、未解析符号和升级写入路径是否已裁剪。报告中的 `cross.executed` 为 `false`。**不要烧录该 ELF**。真实硬件接入还需要复位入口、板级 HAL、内存布局与启动交接实现，详见 [移植说明](/2026/12/16/sylicboot-board-porting/)。

## 5. 调试失败用例

构建后可直接重跑单个测试集，查看标准错误中的断言和启动轨迹。这里使用上次构建的二进制，修改源码后先重新运行构建脚本。

```powershell
.\build\test_boot.exe
.\build\test_download.exe
.\build\test_macro.exe
.\build\test_ab.exe
.\build\test_flash.exe
```

Linux 使用 `./build/test_boot` 等无扩展名程序。若已成功构建密码测试桥，Windows 可用 `& $py tools/crypto_test.py build/crypto_bridge.dll`，Linux 用 `.venv/bin/python tools/crypto_test.py build/crypto_bridge.so`。

| 现象 | 优先检查 |
| --- | --- |
| 找不到编译器 | 查看 `CC` 是否指向旧路径，检查当前 Python 能否导入 `ziglang`，或显式传入 `--cc`。 |
| 只有 125 项通过 | 查看终端的 SKIP 行和 JSON 的 `skipped`。用运行脚本的同一解释器安装密码库。 |
| 动态库加载失败 | 检查 Python 与动态库的位数、架构和路径，重新用同一套主机编译器构建。 |
| 失败后 HTML 仍显示通过 | 报告在整轮成功后才生成。核对 `results.json` 中的 `utc`、`compiler`、`flags` 和 `sha256`，并检查进程退出码。 |
| 报错编号缺失或重复 | 检查每个测试的输出是否严格为 `PASS 编号 描述`，编号是否连续，与脚本中的预期数目是否一致。 |
| 同时执行两个配置时结果不稳定 | 两次运行共用二进制路径。串行运行，或使用彼此隔离的仓库目录。 |
| 轨迹没有从步骤 0 开始 | 启动日志仅保留最近 64 项。查看 BOOT-27，必要时通过 HAL 检查点回调实时采集。 |

若回归终止，先找失败检查点及其前一条操作，再核对恢复路径和最后一行。可从 [启动核心](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_boot.c)、[镜像检查](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_image.c)、[控制器时序](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_ctrl.c) 或 [模拟外设](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/mock/br_mock.c) 进入调试。

## 6. 新增一条启动回归

下面示范试启 B 时发现 B 损坏，启动程序应恢复现场并回到 A。示例使用当前 56 条启动用例之后的编号 `BOOT-57`，不计入上述基线。若分支已有新增项，请使用下一个连续编号。

在 [tests/test_boot.c](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c) 的 `main` 前加入测试函数。这里的 `PAY` 是该测试文件为配套 Mock 镜像定义的载荷偏移。

```c
static int trial_recover_a(void) {
    mock_pair(&m, BR_SPI);
    m.policy.image_request = br_ab_request(1);
    m.disk[BR_SPI][MOCK_B + PAY] ^= 1u;
    CHECK(mock_boot(&m) == BR_OK);
    CHECK(m.report.has_plan && m.report.plan.requested);
    CHECK(m.report.plan.order[0] == 1 && m.report.slot == 0);
    CHECK(failure(BR_DATA_HASH, BR_ERR_CORRUPT));
    CHECK(m.opens == 1 && m.restores == 1 && m.jumps == 1);
    CHECK(!m.policy.image_request && pattern('A') && zeroed());
    return 0;
}
```

在同文件 `main` 的最后一个用例之后、`return 0;` 之前注册。

```c
mock_init(&m);
if (trial_recover_a()) return 1;
puts("PASS BOOT-57 trial_recover_a");
```

把 `tools/run.py` 中 `SUITES` 的 `boot` 计数从 56 改为 57。将下面一行追加到 `docs/integration.md` 的测试表末尾，供报告生成器读取。

`|BOOT-57|5.3|请求试启 B，B 载荷损坏，A 正常|恢复一次后启动 A，单次请求已消费，暂存区清零|`

重新运行 `python -X utf8 tools/run.py --crypto off`（使用前文相同的解释器），预期总数为 126。打开新报告搜索 `BOOT-57`，核对输入和判据。原有用例和新用例均需通过。

## 7. 验证边界

可参考 Windows AMD64 的 [Zig 调试](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/reports/zig/results.json)、[Zig 优化](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/reports/optimized/results.json) 和 [TinyCC](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/reports/tcc/results.json) 运行记录。每套均有 133 个独立编号，不能将三次执行相加作为独立用例数。Linux 命令为移植运行步骤，以上 Windows 记录不能作为 Linux 实测证明。

回放中的时间来自 Mock 时钟。JSON 中的 `seconds` 是主机运行各测试集的墙钟时间。两者都不能用来宣称目标芯片的启动延时。实板上还需验证总线电气时序、存储写入的掉电一致性、密码硬件、真实复位及最终跳转。

---

[原文与代码 · kindresy/SylicBoot](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/docs/user-guide.md) · [返回 SylicBoot 文档导航](/2026/12/16/sylicboot-guide/)
