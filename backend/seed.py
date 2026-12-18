"""Demo seed data for the Rehab data backend.

Seeded only when the SQLite database is completely empty (see ``db.init_db``).
All ids are deterministic so a re-run can never duplicate seed rows and the
restart tests can assert on stable identifiers.

Dates are generated relative to the first launch day so that the 7-day
tracking series and the assessment history always look "current" on a fresh
database.

Only SHA-256 digests of the family codes are written to SQLite.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta

try:
    from .common import hash_family_code, iso, utc_now
except ImportError:  # top-level module import (uvicorn --app-dir backend)
    from common import hash_family_code, iso, utc_now  # type: ignore[no-redef]


def _json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)


def _exercise(
    name: str,
    purpose: str,
    how_to_do: list[str],
    sets: str,
    reps: str,
    frequency: str,
    cautions: list[str],
    child_tips: list[str],
) -> dict:
    return {
        "name": name,
        "purpose": purpose,
        "how_to_do": how_to_do,
        "dosage": {"sets": sets, "reps": reps, "frequency": frequency},
        "cautions": cautions,
        "child_tips": child_tips,
    }


# ── Families / accounts ────────────────────────────────────────────────
# The plaintext codes below are only used to derive SHA-256 hashes at seed
# time; SQLite stores ``family_code_hash`` and never the code itself.

def _seed_families(now: datetime) -> list[dict]:
    created = iso(now - timedelta(days=120))
    return [
        {
            "patient_id": "P00001",
            "family_code": "ABC123",
            "display_name": "小明",
            "sex": "male",
            "age": 9,
            "height_cm": 135,
            "weight_kg": 30,
            "created_at": created,
        },
        {
            "patient_id": "P00002",
            "family_code": "XYZ789",
            "display_name": "小红",
            "sex": "female",
            "age": 12,
            "height_cm": 152,
            "weight_kg": 40,
            "created_at": iso(now - timedelta(days=100)),
        },
    ]


# ── Assessments ────────────────────────────────────────────────────────

def _seed_assessments(now: datetime) -> list[dict]:
    xiaoming_old = {
        "summary_id": "seed_asm_P00001_001",
        "patient_id": "P00001",
        "patient_name": "小明",
        "session_id": "session_P00001_eval_001",
        "risk_level": "low",
        "risk_label": "轻度姿态异常",
        "summary_text": (
            "筛查显示孩子存在轻度姿态不对称：双肩轻度不等高，写作业时习惯性歪头，"
            "核心力量偏弱；暂未发现明显脊柱侧弯。建议从日常姿态习惯和核心训练入手，"
            "3 个月后复查观察变化。"
        ),
        "concerns": [
            "双肩轻度不等高",
            "写作业时习惯性歪头",
            "核心力量偏弱",
        ],
        "recommendations": [
            "每日进行 10 分钟姿态矫正操",
            "保持正确坐姿，每 40 分钟起身活动",
            "3 个月后复查脊柱姿态",
        ],
        "translated_summary_text": _json(
            {
                "parent_summary": (
                    "上次检查时，小明的脊柱只有轻微的姿态不对称，还没有发现明显侧弯，"
                    "整体属于低风险，不用太担心。"
                ),
                "what_this_means": (
                    "这个阶段主要和坐姿、站姿习惯以及核心力量有关。通过每天的小练习和"
                    "定期观察，就能把脊柱照顾得很好。"
                ),
                "positive_note": "发现得早，也没有明显侧弯，这是调整习惯的好时机。",
                "key_concerns": ["双肩轻度不等高", "写作业容易歪头", "核心力量偏弱"],
                "next_steps": [
                    "每天完成 10 分钟姿态矫正操",
                    "每 40 分钟起身活动一下",
                    "3 个月后复查脊柱姿态",
                ],
                "when_to_worry": [
                    "出现持续背痛或腿麻",
                    "肩膀高低差越来越明显",
                    "学校体检提示脊柱异常",
                ],
            }
        ),
        "created_at": iso(now - timedelta(days=90)),
    }

    xiaoming_latest = {
        "summary_id": "seed_asm_P00001_002",
        "patient_id": "P00001",
        "patient_name": "小明",
        "session_id": "session_P00001_eval_002",
        "risk_level": "medium",
        "risk_label": "中度脊柱侧弯风险",
        "summary_text": (
            "经专业评估，孩子目前存在轻中度胸段脊柱侧弯（Cobb 角约 18°），伴轻度体态倾斜。"
            "建议立即开始支具干预和特定运动康复训练，每 3 个月复查脊柱全长 X 光片。"
            "当前正值生长发育高峰期，需密切关注侧弯进展速度。"
        ),
        "concerns": [
            "胸段右侧凸 Cobb 角约 18°",
            "双肩不等高（右肩低于左肩约 1.5cm）",
            "Adam 前屈试验可见右侧肋骨隆起",
            "正值生长发育高峰期（9 岁，Risser 0 级）",
        ],
        "recommendations": [
            "每日佩戴脊柱侧弯矫形支具 ≥ 16 小时",
            "每日完成特定脊柱侧弯体操训练（Schroth 方法），每次 30-45 分钟",
            "每 3 个月复查脊柱全长 X 光片，评估 Cobb 角变化",
            "注意坐姿和站姿，避免长时间低头看电子产品",
            "如出现疼痛、麻木或外观明显变化，及时复诊",
        ],
        "translated_summary_text": _json(
            {
                "parent_summary": (
                    "这次复查发现，小明胸段脊柱有轻中度的侧弯（Cobb 角约 18°），"
                    "肩膀也有一点一高一低。别担心，现在正是干预的好时机，"
                    "按康复师的方案坚持训练，大多数孩子都能控制得很好。"
                ),
                "what_this_means": (
                    "简单说，脊柱在胸段向右侧弯了一点，角度还不算大。小明正处在长个子的阶段，"
                    "及时佩戴支具并坚持训练，可以帮助脊柱长得更直。"
                ),
                "positive_note": "发现得比较早，角度还小，孩子配合度也不错，这是非常有利的条件。",
                "key_concerns": [
                    "胸段右侧弯约 18°",
                    "右肩略低于左肩",
                    "前屈时右侧背部略隆起",
                    "处于生长发育高峰期，需要密切观察",
                ],
                "next_steps": [
                    "每天佩戴支具 16 小时以上（训练和睡觉时按康复师指导调整）",
                    "每天完成 30-45 分钟 Schroth 训练",
                    "每 3 个月复查一次脊柱全长 X 光片",
                    "训练时注意观察是否有疼痛或不适",
                ],
                "when_to_worry": [
                    "出现持续背痛、腿麻或无力",
                    "半年内 Cobb 角明显增加",
                    "支具压迫处皮肤破溃",
                ],
            }
        ),
        "created_at": iso(now - timedelta(days=3)),
    }

    xiaohong = {
        "summary_id": "seed_asm_P00002_001",
        "patient_id": "P00002",
        "patient_name": "小红",
        "session_id": "session_P00002_eval_001",
        "risk_level": "low",
        "risk_label": "轻度姿态异常",
        "summary_text": (
            "筛查显示轻微姿态不对称，未发现明显脊柱侧弯。建议保持良好姿势习惯，"
            "每日进行姿态矫正练习，定期随访观察。"
        ),
        "concerns": ["轻度双肩不等高", "日常姿势不良（写作业时容易低头）"],
        "recommendations": ["每日做姿态矫正操 10 分钟", "3 个月后随访复查"],
        "translated_summary_text": _json(
            {
                "parent_summary": (
                    "小红的脊柱整体情况不错，只有轻微的姿态不对称，没有发现明显侧弯，"
                    "属于低风险，保持好习惯并定期观察就可以。"
                ),
                "what_this_means": (
                    "主要是写作业时容易低头、肩膀一边高一边低。每天花 10 分钟做做拉伸和"
                    "姿态练习，就能帮助她站得更直、坐得更正。"
                ),
                "positive_note": "骨骼发育良好，没有明显侧弯，继续保持好习惯就好。",
                "key_concerns": ["双肩轻度不等高", "写作业时容易低头"],
                "next_steps": [
                    "每天 10 分钟姿态矫正操",
                    "写作业保持“一拳一尺一寸”",
                    "3 个月后随访复查",
                ],
                "when_to_worry": [
                    "出现持续背痛或腿麻",
                    "肩膀高低差变得明显",
                    "学校体检提示脊柱异常",
                ],
            }
        ),
        "created_at": iso(now - timedelta(days=10)),
    }

    return [xiaoming_old, xiaoming_latest, xiaohong]


# ── Treatment plans ────────────────────────────────────────────────────

XIAOMING_PLAN_CONTENT = """# 小明个人化脊柱侧弯康复训练方案

## 训练原则
- Schroth 三维脊柱侧弯矫正体操
- 重点矫正胸段右侧凸
- 配合旋转呼吸训练
- 每天坚持，循序渐进

## 热身（5 分钟）
- 猫牛式：缓慢进行，配合呼吸，10 次
- 骨盆前后倾：激活核心肌群，10 次
- 肩胛骨回缩：改善驼背姿势，10 次

## 核心训练（15 分钟）
- 侧平板支撑（右侧）：增强右侧核心力量，3 组 × 30 秒
- 死虫式：核心稳定训练，3 组 × 10 次
- Schroth 旋转呼吸：在矫正位进行深呼吸，5 分钟
- 坐姿脊柱伸展：用泡沫轴辅助，2 分钟

## 拉伸放松（10 分钟）
- 右侧胸椎凹侧拉伸：针对性拉伸缩短肌肉，3 组 × 30 秒
- 胸肌拉伸：改善前侧紧张，2 组 × 30 秒
- 腘绳肌拉伸：改善骨盆位置，2 组 × 30 秒
- 儿童式放松：结束放松，2 分钟

## 注意事项
1. 训练时穿着舒适运动服
2. 训练前确保支具已取下
3. 如出现疼痛立即停止，联系康复师
4. 每天记录训练完成情况"""


XIAOHONG_PLAN_CONTENT = """# 小红日常姿态矫正训练方案

## 训练目标
- 改善双肩不等高和写作业时歪头的习惯
- 增强核心与背部肌群力量，保持脊柱灵活

## 每日训练（约 15 分钟）
- 靠墙站立：后脑勺、肩胛骨、臀部贴墙，保持 2 分钟
- 猫牛式伸展：配合呼吸，10 次 × 2 组
- 小燕飞：俯卧慢慢抬起手臂和腿，8 次 × 2 组
- 胸肌拉伸：门框拉伸，每侧 30 秒 × 2 组

## 日常习惯
- 写作业时保持“一拳一尺一寸”，不歪头、不趴桌
- 每 40 分钟起身活动 5 分钟
- 书包双肩背，避免单肩背重物

## 注意事项
- 动作缓慢，不要追求幅度
- 如出现疼痛及时停止并联系康复师"""


def _xiaoming_translated_plan() -> dict:
    return {
        "parent_title": "小明今日挺拔小课堂",
        "today_focus": (
            "今天重点练习胸段右侧凸的矫正呼吸和核心稳定，动作要慢、呼吸要匀，"
            "爸爸妈妈可以陪着一起数节拍～"
        ),
        "estimated_minutes": 35,
        "exercises": [
            _exercise(
                "猫牛式伸展（热身）",
                "唤醒脊柱和背部肌肉，让身体准备好开始训练。",
                [
                    "跪在垫子上，双手撑地，像小猫一样把背拱起来，慢慢呼气。",
                    "再像小牛一样把肚子往下沉、抬头，慢慢吸气。",
                    "跟着呼吸慢慢来回做，不要着急。",
                ],
                "2 组",
                "10 次",
                "每天训练前",
                ["动作要慢，脖子不要用力仰。", "膝盖下面可以垫一块软垫。"],
                ["可以让爸爸妈妈数“1、2、3…”，每一下都像小猫伸懒腰。"],
            ),
            _exercise(
                "骨盆前后倾",
                "活动骨盆和腰部，找到脊柱中立、舒服的位置。",
                [
                    "仰卧屈膝，双脚踩在垫子上，双手放在身体两侧。",
                    "轻轻把骨盆向后卷，让腰贴近垫子；再轻轻把骨盆向前倾。",
                    "动作幅度小小的，跟着呼吸慢慢来回。",
                ],
                "2 组",
                "10 次",
                "每天",
                ["腰部不要用力往上顶，动作轻缓。", "如果觉得腰酸，先停下来休息。"],
                ["想象小屁股在画一个很小的圆圈，慢慢转。"],
            ),
            _exercise(
                "侧平板支撑（右侧）",
                "增强右侧核心力量，帮助稳定正在生长的脊柱。",
                [
                    "侧躺，用右手小臂撑起身体，手肘在肩膀正下方。",
                    "把身体撑成一条直线，保持 20-30 秒，保持均匀呼吸。",
                    "慢慢放下休息，再进行下一组。",
                ],
                "3 组",
                "每组 30 秒",
                "每天",
                [
                    "如果手腕或肩膀疼，立刻停下来告诉家长。",
                    "身体不要塌腰，屁股不要翘太高。",
                ],
                ["想象自己是一座稳稳的小桥，坚持住就能拿到小星星。"],
            ),
            _exercise(
                "死虫式",
                "锻炼腹部深层核心，保护好正在生长的小脊柱。",
                [
                    "仰卧，双手举起指向天花板，双腿屈膝抬起。",
                    "慢慢伸出右手和左腿，再收回来。",
                    "左右交替，像小虫子划水一样，腰部始终贴紧垫子。",
                ],
                "3 组",
                "10 次",
                "每天",
                ["腰部不要离开垫子。", "动作放慢，配合呼气。"],
                ["可以边做边数数，做完和爸爸妈妈击个掌。"],
            ),
            _exercise(
                "Schroth 旋转呼吸",
                "在矫正姿势下练习针对性呼吸，帮助改善胸段右侧凸。",
                [
                    "按照康复师教的位置坐好或躺好，把身体摆到矫正位。",
                    "用鼻子慢慢吸气，想象把空气送到右侧背部的凹陷处。",
                    "用嘴慢慢呼气，感受肋骨轻轻向内收，重复 5 分钟。",
                ],
                "1 次",
                "5 分钟",
                "每天",
                ["第一次练习时请家长在旁边看护。", "如果头晕或不舒服，马上停下来休息。"],
                ["呼吸像吹泡泡一样，慢慢来，不要憋气。"],
            ),
            _exercise(
                "右侧胸椎凹侧拉伸",
                "放松偏紧的一侧肌肉，让脊柱两边更平衡。",
                [
                    "坐在垫子上，身体轻轻向左侧弯，右手向上举过头顶。",
                    "慢慢呼吸，感受右侧背部有轻轻的拉伸感。",
                    "保持 30 秒后慢慢回到原位。",
                ],
                "3 组",
                "每组 30 秒",
                "每天",
                ["拉到轻微酸胀就好，不要追求疼痛。", "不要晃动或弹震。"],
                ["像小树苗迎着阳光慢慢伸展。"],
            ),
            _exercise(
                "儿童式放松",
                "让后背和心情都放松下来，结束今天的训练。",
                [
                    "跪坐，屁股坐在脚后跟上，双手向前伸。",
                    "额头轻轻贴地，慢慢呼吸 2 分钟。",
                ],
                "1 组",
                "2 分钟",
                "每天训练后",
                ["膝盖不舒服可以在小腿下面垫一条毛巾。"],
                ["闭上眼睛，想象自己在云朵上休息。"],
            ),
        ],
        "stop_conditions": [
            "训练中出现明显疼痛、麻木或头晕时，立即停止。",
            "感到非常疲惫或情绪抗拒时，先暂停休息。",
            "支具压迫处皮肤破皮、疼痛时先停止训练并联系康复师。",
        ],
        "contact_therapist_when": [
            "背痛持续不缓解，或出现腿麻、无力。",
            "连续几天动作做不到位，或疼痛越来越明显。",
            "孩子对支具或训练明显抗拒，需要调整方案时。",
        ],
    }


def _xiaohong_translated_plan() -> dict:
    return {
        "parent_title": "小红今日挺拔小课堂",
        "today_focus": (
            "今天用 15 分钟做一组轻柔的姿态练习，重点找找“站直、坐正”的感觉，"
            "写完作业记得起来活动一下～"
        ),
        "estimated_minutes": 15,
        "exercises": [
            _exercise(
                "靠墙站立",
                "找到身体站直、肩膀放松的感觉。",
                [
                    "背靠墙站好，后脑勺、肩胛骨和臀部轻轻贴住墙面。",
                    "收一点下巴，肩膀放松，双手自然垂在身体两侧。",
                    "保持均匀呼吸，站 2 分钟。",
                ],
                "1 组",
                "2 分钟",
                "每天",
                ["不要把肚子用力往前顶。", "如果觉得累，可以先站 1 分钟。"],
                ["想象自己是一棵笔直的小白杨，头顶有一根线轻轻拉着。"],
            ),
            _exercise(
                "猫牛式伸展",
                "活动脊柱，缓解写作业后的僵硬。",
                [
                    "跪在垫子上，双手撑地。",
                    "像小猫一样拱起背，慢慢呼气；再像小牛一样抬头塌腰，慢慢吸气。",
                    "跟着呼吸来回做 10 次，共 2 组。",
                ],
                "2 组",
                "10 次",
                "每天",
                ["动作轻缓，脖子不要用力。"],
                ["和爸爸妈妈轮流喊“小猫”“小牛”，会更好玩。"],
            ),
            _exercise(
                "小燕飞",
                "锻炼背部肌肉，帮助肩膀和脊柱更稳定。",
                [
                    "俯卧在垫子上，双手向前伸，额头轻轻离地。",
                    "慢慢把手臂和双腿抬离地面一点点，感受背部发力。",
                    "保持 3 秒后放下，做 8 次，共 2 组。",
                ],
                "2 组",
                "8 次",
                "每天",
                ["抬起的幅度不用大，脖子不要后仰。", "腰部不适时马上停止。"],
                ["像一只轻轻起飞的小燕子，慢慢来，不着急。"],
            ),
        ],
        "stop_conditions": [
            "训练中出现明显疼痛或头晕，立即停止。",
            "感到疲惫时先休息，不要勉强完成。",
        ],
        "contact_therapist_when": [
            "背痛持续不缓解，或出现腿麻、无力。",
            "肩膀高低差变得明显。",
            "训练动作总是做不到位，需要调整方案时。",
        ],
    }


def _seed_plans(now: datetime) -> list[dict]:
    return [
        {
            "plan_id": "seed_plan_P00001_001",
            "patient_id": "P00001",
            "patient_name": "小明",
            "therapist_name": "李康复师",
            "plan_content": XIAOMING_PLAN_CONTENT,
            "status": "pending",
            "translated_plan_content": _json(_xiaoming_translated_plan()),
            "created_at": iso(now - timedelta(days=2)),
            "updated_at": None,
        },
        {
            "plan_id": "seed_plan_P00002_001",
            "patient_id": "P00002",
            "patient_name": "小红",
            "therapist_name": "李康复师",
            "plan_content": XIAOHONG_PLAN_CONTENT,
            "status": "pending",
            "translated_plan_content": _json(_xiaohong_translated_plan()),
            "created_at": iso(now - timedelta(days=4)),
            "updated_at": None,
        },
    ]


# ── Daily tracking (last 7 days, ending today) ──────────────────────────

FULL_DAY = [
    ("猫牛式伸展", 5),
    ("侧平板支撑（右侧）", 8),
    ("死虫式", 7),
    ("Schroth 旋转呼吸", 6),
    ("右侧胸椎凹侧拉伸", 4),
    ("儿童式放松", 5),
]
LONG_DAY = [
    ("猫牛式伸展", 5),
    ("骨盆前后倾", 3),
    ("侧平板支撑（右侧）", 10),
    ("死虫式", 8),
    ("Schroth 旋转呼吸", 7),
    ("右侧胸椎凹侧拉伸", 4),
    ("儿童式放松", 3),
]
PARTIAL_DAY = [
    ("猫牛式伸展", 5),
    ("死虫式", 7),
    ("Schroth 旋转呼吸", 6),
]


def _done(items: list[tuple[str, int]]) -> list[dict]:
    return [
        {"name": name, "duration": minutes, "completed": True}
        for name, minutes in items
    ]


def _symptoms(
    pain_level: int,
    pain_location: str,
    abnormal: list[str],
    mood: int,
    *,
    brace_worn: bool = True,
    brace_hours: int = 16,
    brace_skin_issue: str = "无",
    sleep: int = 4,
) -> dict:
    """Build a tracking ``symptoms`` payload.

    Includes the four legacy keys plus the optional brace / sleep fields that
    the parent form collects (brace_worn, brace_hours 0..24,
    brace_skin_issue, sleep 1..5).
    """
    return {
        "pain_level": pain_level,
        "pain_location": pain_location,
        "abnormal_symptoms": abnormal,
        "mood": mood,
        "brace_worn": brace_worn,
        "brace_hours": brace_hours,
        "brace_skin_issue": brace_skin_issue,
        "sleep": sleep,
    }


def _seed_tracking(now: datetime) -> list[dict]:
    # (days_ago, exercises, symptoms, notes) — yesterday is the intentionally
    # missed check-in, mirroring the old demo data.
    specs = [
        (
            6,
            FULL_DAY,
            _symptoms(1, "", [], 4, brace_worn=True, brace_hours=16, brace_skin_issue="无", sleep=4),
            "今天训练完成得不错，孩子配合度提高，动作也比上周标准了。",
        ),
        (
            5,
            LONG_DAY,
            _symptoms(2, "背部右侧", [], 5, brace_worn=True, brace_hours=17, brace_skin_issue="无", sleep=5),
            "所有动作都完成了，做完说后背轻松了不少，晚上主动提醒要打卡。",
        ),
        (
            4,
            PARTIAL_DAY,
            _symptoms(1, "背部右侧", [], 4, brace_worn=True, brace_hours=15, brace_skin_issue="轻微发红", sleep=4),
            "今天作业比较多，只完成了核心训练，明天把拉伸补上。",
        ),
        (
            3,
            FULL_DAY,
            _symptoms(0, "", [], 5, brace_worn=True, brace_hours=16, brace_skin_issue="无", sleep=5),
            "今天状态很好，Schroth 呼吸做得很稳，孩子说像在吹泡泡。",
        ),
        (
            2,
            LONG_DAY,
            _symptoms(2, "背部右侧", [], 4, brace_worn=True, brace_hours=14, brace_skin_issue="无", sleep=4),
            "做完右侧拉伸后有点酸胀，休息一会儿就缓解了，训练整体顺利。",
        ),
        (
            1,
            [],
            _symptoms(4, "背部右侧", [], 3, brace_worn=True, brace_hours=10, brace_skin_issue="无", sleep=3),
            "今天因为学校活动没有完成训练，晚上说后背有点酸，已经帮他热敷休息。",
        ),
        (
            0,
            FULL_DAY,
            _symptoms(
                2, "背部右侧", ["训练后轻微酸痛"], 4,
                brace_worn=True, brace_hours=16, brace_skin_issue="无", sleep=4,
            ),
            "今天训练完成得不错，Schroth 呼吸比昨天更稳了，继续加油！",
        ),
    ]

    records: list[dict] = []
    for days_ago, items, symptoms, notes in specs:
        when = now - timedelta(days=days_ago)
        date_str = when.astimezone().date().isoformat()
        records.append(
            {
                "id": f"seed_trk_P00001_{date_str.replace('-', '')}",
                "patient_id": "P00001",
                "patient_name": "小明",
                "tracking_date": date_str,
                "exercises_completed": _done(items),
                "total_duration_min": sum(minutes for _, minutes in items),
                "symptoms": symptoms,
                "notes": notes,
                "submitted_at": iso(when),
            }
        )
    return records


# ── Scales ─────────────────────────────────────────────────────────────

def _seed_scale_tasks(now: datetime) -> list[dict]:
    return [
        {
            "task_id": "seed_task_P00001_srs22_001",
            "patient_id": "P00001",
            "patient_name": "小明",
            "session_id": "session_P00001_scale_001",
            "scale_id": "SRS-22",
            "status": "pending",
            "scale_data": None,
            "created_at": iso(now - timedelta(days=1)),
            "submitted_at": None,
        }
    ]


# ── Prescriptions (PrescriptionsPage: epoch-second timestamps) ─────────

XIAOMING_PRESCRIPTION = """【小明 · 第一阶段居家康复执行方案】

一、每日训练（约 35 分钟）
1. 热身 5 分钟：猫牛式伸展 10 次 × 2 组、骨盆前后倾 10 次 × 2 组。
2. 核心训练 15 分钟：侧平板支撑（右侧）3 组 × 30 秒、死虫式 3 组 × 10 次、Schroth 旋转呼吸 5 分钟。
3. 拉伸放松 10 分钟：右侧胸椎凹侧拉伸 3 组 × 30 秒、胸肌拉伸 2 组 × 30 秒、儿童式放松 2 分钟。

二、支具佩戴
1. 每天佩戴支具不少于 16 小时，训练和洗澡时取下。
2. 每天检查支具压迫处皮肤；如有明显发红、破皮或疼痛，请及时拍照反馈。

三、生活与习惯
1. 写作业时保持“一拳一尺一寸”，每 40 分钟起身活动 5 分钟。
2. 书包双肩背，避免长时间单侧负重；尽量睡硬板床。

四、复诊安排
1. 每 3 个月复查一次脊柱全长 X 光片，评估 Cobb 角变化。
2. 如出现持续背痛、腿麻或无力，请尽快联系康复师或就医。

康复师：李康复师
温馨提示：训练要循序渐进，动作以不痛为准；家长的陪伴和鼓励是最好的动力。"""

XIAOHONG_PRESCRIPTION = """【小红 · 日常姿态保持计划】

一、每日 15 分钟姿态练习
1. 靠墙站立 2 分钟：后脑勺、肩胛骨、臀部轻贴墙面，收下巴、肩膀放松。
2. 猫牛式伸展 10 次 × 2 组，配合呼吸慢慢完成。
3. 小燕飞 8 次 × 2 组：俯卧，手臂和腿轻轻抬离地面，感受背部发力。
4. 门框胸肌拉伸：每侧 30 秒 × 2 组。

二、日常习惯
1. 写作业保持“一拳一尺一寸”，不歪头、不趴桌。
2. 每 40 分钟起身活动 5 分钟，做做扩胸和肩部绕环。
3. 书包双肩背，避免单肩背重物；每天保证充足睡眠。

三、复查提醒
1. 3 个月后复查脊柱姿态。
2. 如出现背痛或肩膀高低差明显，请提前复诊。

康复师：李康复师"""


def _seed_prescriptions(now: datetime) -> list[dict]:
    xiaoming_created = int((now - timedelta(days=2)).timestamp())
    xiaohong_created = int((now - timedelta(days=4)).timestamp())
    return [
        {
            "id": "seed_rx_P00001_001",
            "patient_id": "P00001",
            "session_id": "session_P00001_eval_002",
            "title": "脊柱侧弯居家康复执行方案（第一阶段）",
            "content": XIAOMING_PRESCRIPTION,
            "status": "active",
            "created_by": "李康复师",
            "created_at": xiaoming_created,
            "updated_at": xiaoming_created,
        },
        {
            "id": "seed_rx_P00002_001",
            "patient_id": "P00002",
            "session_id": "session_P00002_eval_001",
            "title": "日常姿态保持计划",
            "content": XIAOHONG_PRESCRIPTION,
            "status": "active",
            "created_by": "李康复师",
            "created_at": xiaohong_created,
            "updated_at": xiaohong_created,
        },
    ]


def seed_database(conn) -> None:
    """Insert all demo rows.  Must be called inside an open transaction."""
    now = utc_now()

    conn.executemany(
        "INSERT OR IGNORE INTO family_links "
        "(patient_id, family_code_hash, display_name, sex, age, height_cm, weight_kg, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                f["patient_id"],
                hash_family_code(f["family_code"]),
                f["display_name"],
                f["sex"],
                f["age"],
                f["height_cm"],
                f["weight_kg"],
                f["created_at"],
            )
            for f in _seed_families(now)
        ],
    )

    conn.executemany(
        "INSERT OR IGNORE INTO assessments "
        "(summary_id, patient_id, patient_name, session_id, risk_level, risk_label, "
        " summary_text, concerns, recommendations, translated_summary_text, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                a["summary_id"],
                a["patient_id"],
                a["patient_name"],
                a["session_id"],
                a["risk_level"],
                a["risk_label"],
                a["summary_text"],
                _json(a["concerns"]),
                _json(a["recommendations"]),
                a["translated_summary_text"],
                a["created_at"],
            )
            for a in _seed_assessments(now)
        ],
    )

    conn.executemany(
        "INSERT OR IGNORE INTO plans "
        "(plan_id, patient_id, patient_name, therapist_name, plan_content, status, "
        " translated_plan_content, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                p["plan_id"],
                p["patient_id"],
                p["patient_name"],
                p["therapist_name"],
                p["plan_content"],
                p["status"],
                p["translated_plan_content"],
                p["created_at"],
                p["updated_at"],
            )
            for p in _seed_plans(now)
        ],
    )

    conn.executemany(
        "INSERT OR IGNORE INTO tracking "
        "(id, patient_id, patient_name, tracking_date, exercises_completed, "
        " total_duration_min, symptoms, notes, submitted_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                t["id"],
                t["patient_id"],
                t["patient_name"],
                t["tracking_date"],
                _json(t["exercises_completed"]),
                t["total_duration_min"],
                _json(t["symptoms"]),
                t["notes"],
                t["submitted_at"],
            )
            for t in _seed_tracking(now)
        ],
    )

    conn.executemany(
        "INSERT OR IGNORE INTO scale_tasks "
        "(task_id, patient_id, patient_name, session_id, scale_id, status, scale_data, created_at, submitted_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                s["task_id"],
                s["patient_id"],
                s["patient_name"],
                s["session_id"],
                s["scale_id"],
                s["status"],
                s["scale_data"],
                s["created_at"],
                s["submitted_at"],
            )
            for s in _seed_scale_tasks(now)
        ],
    )

    conn.executemany(
        "INSERT OR IGNORE INTO prescriptions "
        "(id, patient_id, session_id, title, content, status, created_by, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                r["id"],
                r["patient_id"],
                r["session_id"],
                r["title"],
                r["content"],
                r["status"],
                r["created_by"],
                r["created_at"],
                r["updated_at"],
            )
            for r in _seed_prescriptions(now)
        ],
    )


# ── Legacy seed upgrade (schema_version 1 -> 2) ────────────────────────

TRACKING_OPTIONAL_FIELDS = ("brace_worn", "brace_hours", "brace_skin_issue", "sleep")

# Newest -> oldest (matches the 7-day seed above).  Used only to backfill
# brace / sleep values into seed tracking rows created by an older version of
# this backend, which did not yet collect those fields.
_TRACKING_BRACE_PRESETS = [
    {"brace_worn": True, "brace_hours": 16, "brace_skin_issue": "无", "sleep": 4},
    {"brace_worn": True, "brace_hours": 10, "brace_skin_issue": "无", "sleep": 3},
    {"brace_worn": True, "brace_hours": 14, "brace_skin_issue": "无", "sleep": 4},
    {"brace_worn": True, "brace_hours": 16, "brace_skin_issue": "无", "sleep": 5},
    {"brace_worn": True, "brace_hours": 15, "brace_skin_issue": "轻微发红", "sleep": 4},
    {"brace_worn": True, "brace_hours": 17, "brace_skin_issue": "无", "sleep": 5},
    {"brace_worn": True, "brace_hours": 16, "brace_skin_issue": "无", "sleep": 4},
]


def upgrade_seed_data(conn) -> int:
    """Backfill brace / sleep fields into legacy seed tracking rows.

    Called by ``db.init_db`` when an existing database was created by an older
    backend version (``schema_version`` < 2).  Only seed rows
    (``seed_trk_P00001_*``) missing some optional symptoms keys are updated;
    the four legacy symptom keys and all user-submitted records are left
    untouched.  Idempotent: returns the number of rows updated.
    """
    rows = conn.execute(
        "SELECT id, symptoms FROM tracking "
        "WHERE id LIKE 'seed_trk_P00001_%' ORDER BY tracking_date DESC"
    ).fetchall()
    updated = 0
    for index, row in enumerate(rows):
        row_id = row[0]
        try:
            symptoms = json.loads(row[1] or "{}")
        except (TypeError, ValueError):
            continue
        if not isinstance(symptoms, dict):
            continue
        missing = [key for key in TRACKING_OPTIONAL_FIELDS if key not in symptoms]
        if not missing:
            continue
        preset = _TRACKING_BRACE_PRESETS[min(index, len(_TRACKING_BRACE_PRESETS) - 1)]
        for key in missing:
            symptoms[key] = preset[key]
        conn.execute(
            "UPDATE tracking SET symptoms = ? WHERE id = ?",
            (json.dumps(symptoms, ensure_ascii=False), row_id),
        )
        updated += 1
    return updated
