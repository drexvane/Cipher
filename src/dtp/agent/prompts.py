"""Dataset-aware starter and follow-up questions shared by the desktop and dashboard."""

from typing import Any


def get_starter_prompts(wh: Any) -> list[str]:
    """Generate dynamic starter questions grounded directly in the active dataset schema."""
    cat = getattr(wh, "catalog", None)
    if cat is not None and getattr(cat, "metrics", None):
        prompts: list[str] = []
        measures = [k for k in cat.metrics.keys() if k.startswith("sum_")]
        dims = list(cat.dimensions.keys()) if getattr(cat, "dimensions", None) else []
        time_grains = getattr(cat, "time_grains", {})

        # 1. Total <measure> by <dim>
        if measures and dims:
            m_name = measures[0].replace("sum_", "").replace("_", " ")
            d_name = dims[0].replace("_", " ")
            prompts.append(f"total {m_name} by {d_name}")

        # 2. Average <measure> by <dim>
        avg_measures = [k for k in cat.metrics.keys() if k.startswith("avg_")]
        if avg_measures and len(dims) > 1:
            m_name = avg_measures[0].replace("avg_", "").replace("_", " ")
            d_name = dims[1].replace("_", " ")
            prompts.append(f"average {m_name} by {d_name}")
        elif avg_measures and dims:
            m_name = avg_measures[0].replace("avg_", "").replace("_", " ")
            d_name = dims[0].replace("_", " ")
            prompts.append(f"average {m_name} by {d_name}")

        # 3. Top ranking
        if measures and dims:
            m_name = measures[0].replace("sum_", "").replace("_", " ")
            d_name = dims[0].replace("_", " ")
            prompts.append(f"top 5 {d_name} by {m_name}")

        # 4. Over time if available
        if measures and time_grains:
            m_name = measures[0].replace("sum_", "").replace("_", " ")
            prompts.append(f"{m_name} over time")

        if prompts:
            return prompts[:4]

    from dtp.agent.session import EXAMPLES
    return EXAMPLES[:4]


def get_follow_up_suggestions(plan: Any, wh: Any) -> list[str]:
    """Derive context-aware follow-up queries from the active plan and catalog."""
    if plan is None:
        return []

    cat = getattr(wh, "catalog", None)
    all_dims = list(cat.dimensions.keys()) if cat and getattr(cat, "dimensions", None) else []
    all_metrics = list(cat.metrics.keys()) if cat and getattr(cat, "metrics", None) else []
    active_by = list(plan.by) if getattr(plan, "by", None) else []
    active_metrics = list(plan.metrics) if getattr(plan, "metrics", None) else []

    suggestions: list[str] = []

    # 1. Alternative breakdown by another dimension
    unused_dims = [d for d in all_dims if d not in active_by]
    if unused_dims:
        clean_dim = unused_dims[0].replace("_", " ")
        suggestions.append(f"break down by {clean_dim}")
        if len(unused_dims) > 1:
            clean_dim2 = unused_dims[1].replace("_", " ")
            suggestions.append(f"by {clean_dim2}")

    # 2. Ranking limit
    if getattr(plan, "limit", None) is None:
        suggestions.append("top 5")

    # 3. Temporal trend
    time_grains = getattr(cat, "time_grains", {}) if cat else {}
    if time_grains and not getattr(plan, "grain", None):
        suggestions.append("over time")

    # 4. Compare with secondary metric
    unused_metrics = [m for m in all_metrics if m not in active_metrics and (m.startswith("sum_") or m.startswith("avg_"))]
    if unused_metrics:
        clean_metric = unused_metrics[0].replace("sum_", "").replace("avg_", "").replace("_", " ")
        suggestions.append(f"and {clean_metric}")

    return suggestions[:4]
