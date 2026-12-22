---
title: '数据库：事务与隔离级别'
tags: ['课程', '数据库', '事务', '隔离级别']
date: '2026-02-03'
category: '课程笔记'
description: '本科数据库课程复习笔记：ACID、并发异常、四种隔离级别与 MySQL/PostgreSQL 的实现差异。'
---

# 数据库：事务与隔离级别

> 本科《数据库系统》课程复习笔记。隔离级别的核心问题是：**并发事务之间，哪些中间状态可以被看见？**

## 1. ACID 速记

| 字母 | 含义               | 一句话解释                         | 实现手段（举例）       |
| ---- | ------------------ | ---------------------------------- | ---------------------- |
| A    | 原子性 Atomicity   | 要么全部提交，要么全部回滚         | undo log               |
| C    | 一致性 Consistency | 事务前后满足约束                   | 约束、触发器、应用逻辑 |
| I    | 隔离性 Isolation   | 并发事务互不干扰（按隔离级别打折） | 锁、MVCC               |
| D    | 持久性 Durability  | 提交后掉电不丢                     | redo log / WAL、刷盘   |

> 其中 **C 更多是应用与约束的责任**；数据库主要保证 A、I、D。把「隔离性」理解成可调节的档位，而不是非黑即白。

## 2. 并发会出什么问题

| 异常                           | 场景                                 | 反例（时间顺序）                                 |
| ------------------------------ | ------------------------------------ | ------------------------------------------------ |
| 脏读 Dirty Read                | 读到别人未提交的数据                 | T2 读到 T1 后来回滚的余额                        |
| 不可重复读 Non-repeatable Read | 同一行两次读取结果不同               | T1 已读余额，T2 更新并提交，T1 再读变大          |
| 幻读 Phantom Read              | 同一范围查询多出/少了行              | T1 统计订单数，T2 插入新订单，T1 再统计变多      |
| 丢失更新 Lost Update           | 两个读-改-写互相覆盖                 | 两个事务都读到 100，各加 10，最后是 110 而非 120 |
| 写偏斜 Write Skew              | 各自检查约束后分别写不同行，整体违约 | 两名值班医生同时请假，都看到「还有另一人在岗」   |

## 3. 四种隔离级别

| 隔离级别         | 脏读 | 不可重复读 | 幻读       | 写偏斜 |
| ---------------- | ---- | ---------- | ---------- | ------ |
| READ UNCOMMITTED | 可能 | 可能       | 可能       | 可能   |
| READ COMMITTED   | 否   | 可能       | 可能       | 可能   |
| REPEATABLE READ  | 否   | 否         | 取决于实现 | 可能   |
| SERIALIZABLE     | 否   | 否         | 否         | 否     |

> 表格是「标准允许的最低保证」，**具体引擎实现会更强**：
>
> - MySQL InnoDB 默认 REPEATABLE READ，通过 MVCC + next-key lock 在不少场景下避免幻读；
> - PostgreSQL 默认 READ COMMITTED；其 REPEATABLE READ 实际是快照隔离，能避免幻读，但仍可能出现写偏斜；
> - PostgreSQL 的 SERIALIZABLE 使用 SSI（可串行化快照隔离），写偏斜也会被检测并中止。

### 3.1 丢失更新为什么常被忽略

在 READ COMMITTED 下，下面这种写法并发执行仍可能丢失更新：

```sql
-- 两个会话同时执行
BEGIN;
SELECT balance FROM accounts WHERE id = 1;   -- 都读到 100
UPDATE accounts SET balance = 110 WHERE id = 1; -- 都写入 110
COMMIT;
```

解决办法不是「换个隔离级别就好」，而是显式加锁或使用原子更新：

```sql
BEGIN;
UPDATE accounts SET balance = balance + 100 WHERE id = 1; -- 原子自增
COMMIT;

-- 或者悲观锁
SELECT balance FROM accounts WHERE id = 1 FOR UPDATE;
```

## 4. 转账示例

```sql
BEGIN;
UPDATE accounts SET balance = balance - 100 WHERE id = 1 AND balance >= 100;
UPDATE accounts SET balance = balance + 100 WHERE id = 2;
COMMIT;
```

注意第一条 `UPDATE` 的 `balance >= 100`：如果影响行数为 0，应用应当回滚，避免把余额扣成负数。事务只保证原子执行，**业务约束仍要自己检查**。

## 5. 一段带重试的事务伪代码

```python
MAX_ATTEMPTS = 5

def transfer(conn, src: int, dst: int, amount: int) -> None:
    for attempt in range(MAX_ATTEMPTS):
        try:
            with conn.transaction():
                cur = conn.execute(
                    "UPDATE accounts SET balance = balance - %s "
                    "WHERE id = %s AND balance >= %s",
                    (amount, src, amount),
                )
                if cur.rowcount == 0:
                    raise ValueError("insufficient balance")
                conn.execute(
                    "UPDATE accounts SET balance = balance + %s WHERE id = %s",
                    (amount, dst),
                )
            return
        except SerializationFailure:
            # SERIALIZABLE 下发生冲突时，退避后重试整个事务
            time.sleep(0.02 * (attempt + 1))
    raise RuntimeError("transaction failed after retries")
```

> SERIALIZABLE 的代价是更高的中止与重试率；在「写偏斜会带来真实损失」的场景（排班、配额、库存）才值得付出这个代价。

## 6. 复习任务

- [x] 能用时间线画出脏读、不可重复读、幻读
- [x] 能解释「丢失更新」与「写偏斜」的区别
- [x] 能说出 MySQL 与 PostgreSQL 的默认隔离级别
- [ ] 能结合 MVCC 解释「读不阻塞写、写不阻塞读」
- [ ] 能说明为什么 SERIALIZABLE 需要应用层重试
- [ ] 对比 WAL 与 undo/redo 在崩溃恢复中的作用

## 7. 延伸阅读

- [《数据密集型应用系统设计》第 5 章：复制](../../book/reading-notes/ddia-ch05-replication.md) —— 从副本一致性的角度看「可见性」。
- [操作系统：进程、线程与调度](./operating-systems.md) —— 临界区与并发控制的操作系统视角。
- [项目 Alpha：面向个人知识库的语义检索](../../research/project-alpha.md) —— 文档标注一致性（κ 系数）与「数据库一致性」不是同一回事，别混淆术语。

---

**相关链接**：[操作系统：进程、线程与调度](./operating-systems.md) · [示例库导览](../../README.md)
