---
title: "主机真实密码算法集成测试"
date: 2026-12-16 10:50:00
categories: [嵌入式开发, 处理器架构, BootROM]
tags: [bootrom, sylicboot, code-analysis, secure-boot]
permalink: 2026/12/16/sylicboot-crypto/
---

这 8 项可选用例针对第 2、3、4 章，检查镜像字节如何进入 C 核心，例如只改动版本号、重新计算摘要之后，头部签名还能不能通过。启动选择、头部解析、摘要及签名的调用顺序、失败分流和移交仍由 C 实现。只有密码学运算通过 HAL 回调交给 Python。基础 Mock 套件无需 Python 密码库。

## 复现

在项目根目录执行。需 Python 3、`cryptography` 和与 Python 位数相同的 C 编译器。只加载自行构建的测试库。

Windows PowerShell 使用 Zig。

~~~powershell
New-Item -ItemType Directory -Force build | Out-Null
$sources = (Get-ChildItem src/*.c).FullName
zig cc -std=c11 -Wall -Wextra -Werror -pedantic -shared -Iinclude -Imock $sources mock/br_mock.c tests/crypto_bridge.c -o build/crypto_bridge.dll
if ($LASTEXITCODE -ne 0) { throw "C bridge build failed" }
python tools/crypto_test.py build/crypto_bridge.dll
~~~

Linux 使用 GCC 或 Clang。

~~~sh
mkdir -p build
cc -std=c11 -Wall -Wextra -Werror -pedantic -fPIC -shared -Iinclude -Imock src/*.c mock/br_mock.c tests/crypto_bridge.c -o build/crypto_bridge.so
python3 tools/crypto_test.py build/crypto_bridge.so
~~~

每次执行重新生成临时密钥、随机 IV、512 字节随机明文和测试镜像。脚本不写出私钥、对称密钥或镜像。成功逐行打印 PASS，任何不符合预期的阶段、回调顺序、明文或跳转次数都会使测试失败。Python 回调捕获异常，返回失败值，再由测试程序报告，避免把回调异常当成预期拒绝。

## 演示格式和信任边界

本套件独立构造 BOR1 镜像，整数按小端排列，使用固定前缀、一个 END 指令、两段摘要、两段签名，然后放密文。公钥坐标和 ECDSA 签名分量各为 32 字节大端无符号整数。签名使用 P-256 与 SHA-256。头部、密文和签名验证公钥的摘要均用 SHA-256 计算。

| 数据 | 定义 |
| --- | --- |
| C | 104 字节前缀和 4 字节 END |
| P | AES-128-CBC 密文，明文块对齐，无填充 |
| H | C、SHA-256(C)、SHA-256(P) 顺序拼接 |
| 信任参考 | 由测试环境预置的 SHA-256(X 连接 Y)，独立于输入镜像 |
| 头部签名 | 对 ASCII 域标记 BOR1-test/header、一个零字节和 H 签名 |
| 载荷签名 | 对 ASCII 域标记 BOR1-test/payload、一个零字节、H 和 P 签名 |

验证端先比较镜像公钥摘要与外部信任参考，再使用受信任公钥验签。两种签名使用不同的消息前缀，载荷签名还绑定同一镜像的头部。只有前置检查、签名和版本检查全部成功才进入解密。CBC 的 IV 与密钥由同一份可信测试夹具持有，一轮中只有一次加密，变体复用该密文。此选择仅适配演示 HAL，没有定义量产镜像的 IV 分发、存储和密钥管理。

## 判定标准

| 编号 | 激励 | 预期 |
| --- | --- | --- |
| CR-01 | 正确签名、密文、版本恰好等于下限 | 逐字节核对模拟 RAM 中的明文，恰好移交一次 |
| CR-02 | 翻转头部版本字段的一位 | 头部摘要阶段报损坏 |
| CR-03 | 在 CR-02 基础上重算头部摘要 | 摘要通过，原头部签名失效 |
| CR-04 | 用另一把临时密钥制作一份自洽镜像 | 公钥不匹配外部信任参考，头部认证失败 |
| CR-05 | 翻转一位密文 | 头部验证通过，载荷摘要报损坏 |
| CR-06 | 替换为同密文、同公钥、另一版本头部对应的载荷签名 | 两个摘要均通过，载荷认证失败 |
| CR-07 | 合法签名，但镜像版本低于设备策略下限 | 头部认证阶段终止，不进入载荷处理 |
| CR-08 | 全部校验通过后注入解密 HAL 错误 | 解密阶段终止，禁止移交 |

所有负例均检查最终停止、零次移交。摘要损坏允许走介质恢复流程，其他介质在本夹具中均不存在，判定时读取首个出错的检查点。安全类错误则要求只打开过首选介质。测试仅验证主机中的真实算法与 C 控制流，未验证芯片的 OTP、密钥隔离、硬件加速器、板级启动或执行时间。

---

[原文与代码 · kindresy/SylicBoot](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/docs/crypto.md) · [返回 SylicBoot 文档导航](/2026/12/16/sylicboot-guide/)
