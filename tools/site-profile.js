'use strict';

// Editorial choices only. Category names and paths stay in the existing taxonomy.
module.exports = {
  topics: [
    { name: 'I3C', mark: 'I3C', description: '从两根线上的事务，走到控制器、裸机与 Linux 驱动。', order: ['i3c-basic-spec', 'i3c-controller-guide', 'i3c-target-study', 'i3c-linux-driver'] },
    { name: 'MCTP 与 PLDM', mark: 'M/P', description: '读懂网络与 ID，沿双端架构跟进移植、调试和验收。', order: ['mctp-pldm-network-ids-packet-path', 'mctp-pldm-topologies-from-simple-to-complex', 'mctp-pldm-porting-software-architecture', 'mctp-pldm-linux-kernel-and-libraries', 'mctp-pldm-i3c-milestone-20261125', 'i3c-mctp-regression-milestone-20261126', 'mctp-i3c-two-fragment-rx-recovery', 'mctp-pldm-porting-acceptance-testcases'] },
    { name: 'PCIe', mark: 'PCIe', description: '从拓扑、枚举与地址开始，沿事务、DMA 和中断读到 Linux 驱动与控制器。入门先读下面的主线，进阶内容按四个分类继续查阅。', readingLimit: 12, order: ['pcie_introduction', 'pcie-configuration-ecam-routing', 'pcie-bdf-requester-id', 'pcie-bar-address-translation', 'pcie-endpoint-transaction-walkthrough', 'pcie-memory-tlp-completion', 'pcie-data-link-replay-flow-control', 'pcie-link-lane-ltssm', 'pcie-dma-linux-api', 'pcie-intx-msi-msix', 'pcie-linux-pci-core', 'pcie-linux-function-driver', 'pcie_software1', 'pcie-linux-host-controller', 'pcie-cadence-core-architecture', 'pcie-cadence-register-programming', 'pcie_fw'] },
    { name: 'DMA', mark: 'DMA', description: '从一笔内存搬运出发，理解硬件配置与 DMAEngine。', order: ['axidma-basics', 'axidma', 'linux_dma'] },
    { name: 'I2C', mark: 'I²C', description: '协议时序、控制器实现，以及驱动里容易踩到的边界。', order: ['i2c', 'i2c_controller', 'i2c_controller_1'] },
    { name: 'SD', mark: 'SD', description: '沿卡、总线与 Linux MMC 子系统梳理存储访问。', order: ['sd_introduction', 'emmc-cqhci-doorbell-timeout', 'imx93-emmc-warm-reboot'] },
    { name: 'SPI', mark: 'SPI', description: '沿片选、时钟和 FIFO 追踪一次 Flash 读取。', order: ['spi-flash-read-path'] },
    { name: 'USB', mark: 'USB', description: '从主机的下载进度追到板端交接，再看驱动怎样收尾。', order: ['usb-download-bl2-handoff', 'usb-unplug-download-progress', 'usb-tx-pending-lifetime'] },
    { name: 'AVSBus 与电源管理', mark: 'AVS', description: '拆开调压器的响应帧，把读回值与总线校验对上。', order: ['avsbus-status-crc'] },
    { name: '处理器架构', mark: 'CPU', description: '从串口收到一个字节开始，分别走一遍 RISC-V 和 Arm 的中断路径。另有一组 SRAM 实验，记录打开与关闭缓存后 CPU 读到了什么。', order: ['riscv-architecture-interrupt-basics', 'riscv-aia-interrupt-path', 'arm-gic-interrupt-walkthrough', 'arm-gic-vs-riscv-aia', 'zephyr-riscv-uart-interrupt-stack', 'linux-riscv-aplic-imsic-uart-interrupt', 'cache-admission-sram-observation'] },
    {
      name: 'BootROM',
      mark: 'ROM',
      description: '从 SylicBoot 的启动回放出发，了解镜像怎样装载、启动失败怎样恢复，以及 HAL 怎样接入板级硬件。',
      readingTitle: 'SylicBoot 文档导航',
      order: [
        'sylicboot-guide', 'sylicboot-design', 'sylicboot-user-guide', 'sylicboot-architecture',
        'sylicboot-features', 'sylicboot-board-porting', 'sylicboot-flash-sfdp',
        'sylicboot-flash-negotiation', 'sylicboot-ab-recovery', 'sylicboot-macro',
        'sylicboot-download', 'sylicboot-crypto', 'sylicboot-integration-tests'
      ]
    },
    { name: 'GPU 通信', mark: 'GPU', description: '核对网卡写进显存的数据，也读懂 GPU 日志里的时间戳。', order: ['roce-gpu-data-verification', 'cpu-gpu-clock-correlation'] },
    { name: '测试仪器与协议分析', mark: 'LA', description: '拿一段逻辑分析仪采样，沿时钟边沿读出总线上的字节。', order: ['decodehub-spi-waveform-to-event'] },
    { name: '视频编解码', mark: '视频', description: '跟着解码器交出和收回一帧图像，看缓冲区由谁负责。', order: ['hevc-output-buffer-return'] },
    { name: '工程实践', mark: 'AI', description: '沿日志读异常现场，也动手检验知识库能否找回手册里的原文和配图。', order: ['agent-dma-exception-evidence', 'local-manual-knowledge-base'] },
    { name: 'AI', mark: 'AI', description: '记录 AI 工具的概念、技能配置与使用中的问题。', order: [] },
    { name: '生活记录', mark: '日常', description: '给阅读、思考和工作之外的日常留一点地方。', order: [] }
  ],
  featured: ['mctp-pldm-network-ids-packet-path', 'axidma-basics', 'pcie_software1'],
  current: {
    date: '2026-11-30',
    title: 'I3C → MCTP → PLDM',
    status: '基础查询已通过。本轮连续两片在 Target 重组为 65 B，满包回读待验证。',
    architecture: '/2026/11/27/mctp-pldm-porting-software-architecture/',
    testcases: '/2026/11/27/mctp-pldm-porting-acceptance-testcases/'
  },
  evidence: {
    'mctp-pldm-i3c-milestone-20261125': { label: '阶段记录 · 首包地址 NACK', date: '2026-11-25' },
    'i3c-mctp-regression-milestone-20261126': { label: '基础查询通过 · 分包待回归', date: '2026-11-26' },
    'mctp-i3c-two-fragment-rx-recovery': { label: '连续双片接收与重组通过', date: '2026-11-30' },
    'mctp-pldm-porting-software-architecture': { label: '架构基线 · 范围已说明', date: '2026-11-27' },
    'mctp-pldm-porting-acceptance-testcases': { label: '验收计划 · 待执行', date: '2026-11-27' }
  }
};
