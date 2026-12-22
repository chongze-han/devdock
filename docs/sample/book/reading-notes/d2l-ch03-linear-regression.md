---
title: '《动手学深度学习》第 3 章：线性回归'
tags: ['图书', '深度学习', '线性回归', '优化']
date: '2026-02-08'
category: '图书'
description: 'D2L 第 3 章阅读笔记：线性回归模型、平方损失、小批量随机梯度下降、从零实现与简洁实现的关键细节。'
---

# 《动手学深度学习》第 3 章：线性回归

> 原书：Aston Zhang、Zachary C. Lipton、Mu Li、Alexander J. Smola，_Dive into Deep Learning_（《动手学深度学习》）。
> 本章对应「线性神经网络」：3.1 线性回归、3.2 从零开始实现、3.3 简洁实现。以下为读后整理。

## 1. 线性回归模型

给定输入特征 `x = (x₁, …, x_d)`，预测：

```text
ŷ = w₁x₁ + w₂x₂ + … + w_d x_d + b = wᵀx + b
```

- `w` 是权重，`b` 是偏置；
- 用矩阵表示：`ŷ = Xw + b`，其中 `X` 的每一行是一个样本；
- 线性回归既是「模型」也是「单层全连接网络」。

### 1.1 损失函数

平方损失：`ℓ(y, ŷ) = ½ (ŷ − y)²`。

整个训练集上的损失取平均：

```text
L(w, b) = (1/n) Σ_i ½ (wᵀx_i + b − y_i)²
```

> 平方损失来自「噪声服从高斯分布时的极大似然估计」；这解释了为什么它适合回归，也提示了它对异常值敏感。

## 2. 小批量随机梯度下降

解析解 `w* = (XᵀX)⁻¹Xᵀy` 在特征维度很高或 `XᵀX` 不可逆时并不好用；实践中用迭代优化：

```text
w ← w − η · (1/|B|) Σ_{i∈B} ∇_w ℓ_i(w, b)
b ← b − η · (1/|B|) Σ_{i∈B} ∇_b ℓ_i(w, b)
```

| 超参数   | 作用                  | 过大的表现             | 过小的表现              |
| -------- | --------------------- | ---------------------- | ----------------------- |
| 学习率 η | 每步走多远            | 震荡、发散             | 收敛很慢                |
| 批量大小 | 梯度估计的方差 / 吞吐 | 显存不足、泛化可能变差 | 噪声大、每 epoch 步数多 |
| epoch 数 | 训练轮数              | 过拟合                 | 欠拟合                  |

## 3. 从零实现

```python
import numpy as np

def synthetic_data(w, b, num_examples, seed=0):
    rng = np.random.default_rng(seed)
    X = rng.normal(0, 1, (num_examples, len(w)))
    y = X @ w + b
    y += rng.normal(0, 0.01, y.shape)   # 观测噪声
    return X, y.reshape(-1, 1)

def sgd(params, lr, batch_size):
    for p in params:
        p -= lr * p.grad / batch_size    # 损失已求和，这里取平均
        p.grad.zero_()

def squared_loss(y_hat, y):
    return (y_hat - y.reshape(y_hat.shape)) ** 2 / 2
```

训练循环的关键顺序：

1. 采样小批量；
2. 前向计算预测与损失；
3. `loss.backward()` 累加梯度；
4. `sgd(...)` 更新参数并清零梯度；
5. 每个 epoch 结束后打印平均损失。

> 常见 bug：忘记除 `batch_size`、忘记清零梯度、把 `y` 的形状搞错导致广播成矩阵而不是逐样本损失。

## 4. 简洁实现

用深度学习框架时，模型、损失与优化器分别由 `nn.Linear`、`nn.MSELoss` 与 `torch.optim.SGD` 提供：

```python
import torch
from torch import nn

net = nn.Sequential(nn.Linear(2, 1))
net[0].weight.data.normal_(0, 0.01)
net[0].bias.data.fill_(0)

loss = nn.MSELoss()
trainer = torch.optim.SGD(net.parameters(), lr=0.03)

for epoch in range(3):
    for X, y in data_iter:
        l = loss(net(X), y)
        trainer.zero_grad()
        l.backward()
        trainer.step()
```

注意：`nn.MSELoss` 默认对 batch 取平均，因此学习率与「从零实现」中的求和版本需要相应调整。

## 5. 关键观察

1. **向量化**：把循环写成矩阵运算，才能利用 GPU 与 BLAS；
2. **损失尺度影响学习率**：损失是求和还是平均，会使有效步长相差 `batch_size` 倍；
3. **梯度检查**：用自己的解析梯度与数值梯度对比，是排查反向传播 bug 的通用方法；
4. **线性回归的局限**：只能拟合仿射关系，特征需要人工设计或交给更深的网络。

## 6. 与课程和其他笔记的联系

- 梯度下降的收敛分析见 [凸优化笔记：梯度下降与收敛性](../../course/graduate/凸优化笔记.md)：本章是「怎么做」，那篇笔记是「为什么能收敛、多快」。
- [文献卡片：Attention Is All You Need](../../literature/attention-is-all-you-need.md) 中的前馈网络，本质上就是逐位置的两层线性变换 + 激活函数；线性层是 Transformer 的基本积木。
- 损失尺度 / 学习率的问题，和 [IDEA：从链接网络到语义图谱](../../research/idea-semantic-graph.md) 中「分数归一化后再融合」是同一类工程细节。

## 7. 课后任务

- [x] 用 NumPy 实现线性回归的最小二乘闭式解，并与 SGD 结果对比
- [x] 观察学习率取 0.03 / 0.3 / 3.0 时损失曲线的差异
- [x] 解释 `MSELoss` 与手写 `squared_loss` 的尺度差异
- [ ] 给特征加入噪声与离群点，观察模型系数如何变化
- [ ] 推导「高斯噪声假设下平方损失等价于极大似然」
- [ ] 实现 mini-batch 大小的消融，记录每 epoch 时间与最终损失

---

**相关链接**：[凸优化笔记：梯度下降与收敛性](../../course/graduate/凸优化笔记.md) · [文献卡片：Attention Is All You Need](../../literature/attention-is-all-you-need.md) · [示例库导览](../../README.md)
