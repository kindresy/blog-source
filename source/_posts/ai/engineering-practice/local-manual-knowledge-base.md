---
title: "手册进了知识库，还能顺着回答找回原图吗？"
date: 2026-12-01 10:30:00
description: "用一页带接线示意的自制手册，在 kb-agent 里实测重复导入、丢图、引用回退，以及人工修订如何进入正式笔记。"
categories: ["AI", "工程实践"]
tags: ["knowledge-base", "markdown", "evidence", "tutorial"]
permalink: "2026/12/01/local-manual-knowledge-base/"
toc: true
---

把一份手册导出成 Markdown，通常会得到一个正文文件和旁边一袋图片。过几个月问知识库“指示灯什么时候亮”，它能报出手册名字。可当时最想看的偏偏是那张接线图。它还在吗？引用能带我找到它吗？

我用本地命令行工具 `kb-agent` 做了个小实验。手册只有一页，写的是一个虚构的 READY 灯。这样一来，库里究竟有几张图、原文有没有说过某句话，都能亲手核对。本次使用公开仓库的 `4e1b190` 版本，安装后运行 `kb` 即可跟做。[项目与安装说明](https://github.com/kindresy/kb_agent/tree/4e1b19045ed7a911ea38b9fb141606c96a775af1)

## 给灯画一张最小的图

在一个空目录里准备 `lamp/lamp.md`，内容如下。

```markdown
# Lamp

## READY LED

The READY lamp stays dark until the latch closes.

![Latch wiring](lamp.assets/latch.svg)
```

同级建一个 `lamp.assets` 目录，把下面这行存成 `latch.svg`。图上只有一条关系，从锁扣指向 READY 灯。正文也只说锁扣闭合前灯一直灭，没交代闭合后多久会亮。

```xml
<svg xmlns="http://www.w3.org/2000/svg" width="240" height="36"><text x="4" y="25">Latch → READY lamp</text></svg>
```

回到包含 `lamp` 的目录，新建知识库，把整份手册交给它。

```sh
kb init bench
cd bench
kb ingest ../lamp/
kb ingest ../lamp/
kb compile --fast
```

第一次导入显示 1 份来源，第二次显示 0，随后编译检查通过。打开库内的 `sources/manuals/lamp/lamp.md`，同目录下就有 `lamp.assets/latch.svg`。原来的相对链接仍然能用。在 `.kb/source_index.jsonl` 里，手册和配图挂在同一条来源记录下面，编号是 `lamp`。

## 同一份手册，换了图会怎样？

我在原始 SVG 里把 READY 改成 STATUS，Markdown 一个字也没动。再次导入，结果还是 **0 份**。打开归档里的 SVG，写的仍是 READY。翻看导入逻辑就能解释这件事：这一版用 Markdown 主文件的 SHA-256 决定是否跳过整包。单独改图不会让这个值变化。如果新版手册只换过插图，要连着正文记一条图版修订，再核对重新导入的来源和图片。

还有一个方向值得试。在临时库里把**归档副本**里的 SVG 暂时挪走，再运行 `kb compile --fast`，得到两条不同的报错。

| 检查结果 | 它顺着什么找到了问题 |
|---|---|
| `missing_package_asset` | 来源索引登记了这张图，去归档位置查却找不到 |
| `broken_package_markdown_link` | 从正文里的相对链接出发，也打不开目标 |

把归档图片放回去，检查重新通过。到这里，能确认的是正文引用的文件确实存在。要知道归档里是不是刚改过的那一版，还得打开图看 READY 或 STATUS。

## 两个问题，拿到了同一个引用

我在库里问了两次，第二次问的是手册从未涉及的内容。

```sh
kb ask "READY lamp"
kb ask "外壳用什么颜色"
```

两次命令各打印一个 `Session` 目录，里面都有 `answer.md` 和 `evidence_pack.json`。回答里都出现了 `kb://source/lamp`。如果只数有没有引用，两次都像找到了答案。打开各自的证据文件，区别就出来了。

| 问题 | 证据文件里的 `why_relevant` | 读者能确认什么 |
|---|---|---|
| `READY lamp` | `source metadata matched question terms` | 问题里的 lamp 命中了来源名称。顺着索引打开归档 Markdown，能找到原句和配图 |
| 外壳用什么颜色 | `fallback source evidence` | 检索没命中，程序返回了库里第一份来源。手册没有给出颜色 |

这版检索按英文、数字和下划线组成的词匹配，纯中文问题在这里没有产生可匹配的词。回答由本地规则和模板生成。它保留了回到手册的路；至于锁扣和 READY 灯是什么关系，最终核对的是归档中的那句话和那张图。

## 怎样让下一次查手册的人看到我的补注？

我想补一句“闭合后多快亮还需测量”。如果直接改归档正文，以后就分不清这句话出自手册还是出自读者。这个工具给问答记录和正式笔记各留了位置。用第一次查询打印的会话路径准备草稿，记下命令返回的 `Learn run` 编号。

```sh
kb learn --from-session "$session_path"
```

新生成的 Markdown 在 `reviews/pending_notes/<编号>/` 下，此时正式笔记目录里还没有它。我打开草稿，补上那句话，保留对 `lamp` 的来源引用，再把返回的编号填入 `run_id` 执行接受操作。

```sh
kb accept "$run_id"
kb compile --fast
```

这次输出是 `Promoted notes: 1`，检查通过。在 `notes/concepts/generated/` 打开新笔记，能读到刚加的补注，再去看归档手册，里面仍只有灯亮条件的原句。以后有人追问“锁扣闭合后能不能立即采样”，这两份文件就给出了不同的依据：手册说了什么，以及我们还欠哪一次测量。
