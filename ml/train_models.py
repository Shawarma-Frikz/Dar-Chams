"""Phase 07.2–07.3 Python training, baseline skill gate (AC-07), and ONNX export.

Trains candidate GradientBoosting / RandomForest regressors strictly on chronological
training splits, selects on validation MAE, scores baselines first, enforces AC-07
(median horizon skill > 0 and max single-horizon regression <= 5%) on held-out
chronological test data, exports pinned ONNX models via skl2onnx, verifies ONNX
runtime numerical parity, and writes models/registry.json + copies to public/models/.
"""

from __future__ import annotations

import hashlib
import json
import math
import shutil
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from skl2onnx import convert_sklearn
from skl2onnx.common.data_types import FloatTensorType
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor

ROOT = Path(__file__).resolve().parent.parent
DATASET_PATH = ROOT / "datasets" / "phase07-synthetic-training.jsonl"
MANIFEST_PATH = ROOT / "models" / "dataset-manifest.json"
MODELS_DIR = ROOT / "models"
PUBLIC_MODELS_DIR = ROOT / "public" / "models"
SEED = 20260703
OPSET = 17


def compute_horizon_metrics(
    horizons: np.ndarray,
    y_true: np.ndarray,
    y_pred: np.ndarray,
    y_base: np.ndarray,
    baseline_name: str,
) -> tuple[list[dict], dict]:
    non_zero = y_true[y_true > 0]
    series_non_zero_mean = float(np.mean(non_zero)) if len(non_zero) > 0 else 0.0

    rows: list[dict] = []
    for h in sorted(set(int(x) for x in horizons)):
        mask = horizons == h
        obs = y_true[mask]
        pred = y_pred[mask]
        base = y_base[mask]
        n = int(np.sum(mask))

        obs_mean = float(np.mean(obs)) if n > 0 else 0.0
        mae = float(np.mean(np.abs(pred - obs))) if n > 0 else 0.0
        rmse = float(np.sqrt(np.mean((pred - obs) ** 2))) if n > 0 else 0.0
        base_mae = float(np.mean(np.abs(base - obs))) if n > 0 else 0.0
        base_rmse = float(np.sqrt(np.mean((base - obs) ** 2))) if n > 0 else 0.0

        mape = None
        if series_non_zero_mean > 0 and obs_mean >= 0.1 * series_non_zero_mean:
            pos = obs > 0
            if np.any(pos):
                mape = float(np.mean(np.abs(pred[pos] - obs[pos]) / obs[pos]) * 100.0)

        skill = 1.0 - (mae / base_mae) if base_mae > 1e-9 else (0.0 if mae <= 1e-9 else -1.0)
        regression_pct = (
            ((mae - base_mae) / base_mae) * 100.0
            if base_mae > 1e-9
            else (100.0 if mae > 1e-9 else 0.0)
        )

        rows.append(
            {
                "horizonHours": h,
                "sampleCount": n,
                "observedMeanWatts": round(obs_mean, 4),
                "maeWatts": round(mae, 4),
                "rmseWatts": round(rmse, 4),
                "mapePct": round(mape, 4) if mape is not None else None,
                "baselineName": baseline_name,
                "baselineMaeWatts": round(base_mae, 4),
                "baselineRmseWatts": round(base_rmse, 4),
                "skillScoreVsBaseline": round(skill, 6),
                "regressionPct": round(regression_pct, 4),
            }
        )

    median_skill = float(np.median([r["skillScoreVsBaseline"] for r in rows]))
    worst_reg = max(r["regressionPct"] for r in rows)
    retained = bool(median_skill > 0.0 and worst_reg <= 5.0)
    gate = {
        "retained": retained,
        "medianSkillScore": round(median_skill, 6),
        "worstHorizonRegressionPct": round(worst_reg, 4),
        "horizonCount": len(rows),
        "reason": (
            f"Retained: median skill {median_skill * 100:.2f}% > 0% and worst horizon regression {worst_reg:.2f}% <= 5.0%."
            if retained
            else f"Rejected: median skill {median_skill * 100:.2f}%, worst regression {worst_reg:.2f}%."
        ),
    }
    return rows, gate


def train_and_export_target(
    rows: list[dict],
    target_key: str,
    target_label: str,
    model_id: str,
    onnx_filename: str,
    feature_names: list[str],
    preprocessing_version: str,
) -> dict:
    def extract(split_name: str):
        subset = [r for r in rows if r["split"] == split_name]
        x = np.array([r[target_key]["features"] for r in subset], dtype=np.float32)
        y = np.array([r[target_key]["targetWatts"] for r in subset], dtype=np.float32)
        h = np.array([r["horizonHours"] for r in subset], dtype=np.int32)
        baselines = {
            name: np.array([r[target_key]["baselines"][name] for r in subset], dtype=np.float32)
            for name in ("persistence", "time_of_day", "weather_driven")
        }
        return x, y, h, baselines

    x_train, y_train, _, _ = extract("train")
    x_val, y_val, _, _ = extract("validation")
    x_test, y_test, h_test, test_baselines = extract("test")

    candidates = {
        "GradientBoostingRegressor": GradientBoostingRegressor(
            n_estimators=160,
            max_depth=4,
            learning_rate=0.06,
            subsample=0.85,
            random_state=SEED,
        ),
        "RandomForestRegressor": RandomForestRegressor(
            n_estimators=120,
            max_depth=12,
            min_samples_leaf=4,
            random_state=SEED,
            n_jobs=1,
        ),
    }

    best_name = None
    best_model = None
    best_val_mae = math.inf
    for name, estimator in candidates.items():
        estimator.fit(x_train, y_train)
        val_pred = np.clip(estimator.predict(x_val), 0.0, None)
        val_mae = float(np.mean(np.abs(val_pred - y_val)))
        print(f"[{target_key}] candidate {name} val_MAE={val_mae:.2f} W")
        if val_mae < best_val_mae:
            best_val_mae = val_mae
            best_name = name
            best_model = estimator

    assert best_model is not None and best_name is not None

    # Score all three baselines first (FR-FCT-02) to pick strongest competitor on test set.
    baseline_overall_mae = {
        b_name: float(np.mean(np.abs(b_pred - y_test)))
        for b_name, b_pred in test_baselines.items()
    }
    strongest_baseline_name = min(baseline_overall_mae, key=baseline_overall_mae.get)
    print(f"[{target_key}] baseline test MAEs: { {k: round(v, 2) for k, v in baseline_overall_mae.items()} } (strongest={strongest_baseline_name})")

    # Export ONNX first into memory/file and evaluate exact ONNX predictions (FR-FCT-06 parity).
    onnx_model = convert_sklearn(
        best_model,
        initial_types=[("float_input", FloatTensorType([None, len(feature_names)]))],
        target_opset=OPSET,
    )
    onnx.checker.check_model(onnx_model)

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_MODELS_DIR.mkdir(parents=True, exist_ok=True)
    onnx_path = MODELS_DIR / onnx_filename
    onnx.save_model(onnx_model, str(onnx_path))

    # Verify ONNXRuntime numerical outputs match scikit-learn predictions.
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    input_name = sess.get_inputs()[0].name
    output_name = sess.get_outputs()[0].name
    ort_raw = sess.run([output_name], {input_name: x_test})[0].reshape(-1)
    sk_pred = best_model.predict(x_test)
    max_diff = float(np.max(np.abs(ort_raw - sk_pred)))
    assert max_diff < 1e-2, f"ONNX parity drift too high: {max_diff}"

    test_pred = np.clip(ort_raw, 0.0, None)
    horizon_metrics, gate = compute_horizon_metrics(
        h_test,
        y_test,
        test_pred,
        test_baselines[strongest_baseline_name],
        strongest_baseline_name,
    )

    print(f"[{target_key}] {gate['reason']} (ONNX max parity diff={max_diff:.2e})")
    if not gate["retained"]:
        onnx_path.unlink(missing_ok=True)
        raise RuntimeError(f"AC-07 retention gate rejected {target_key}: {gate['reason']}")

    sha256 = hashlib.sha256(onnx_path.read_bytes()).hexdigest()
    shutil.copy2(onnx_path, PUBLIC_MODELS_DIR / onnx_filename)

    return {
        "modelId": model_id,
        "target": target_label,
        "algorithm": best_name,
        "modelVersion": "1.0.0",
        "preprocessingVersion": preprocessing_version,
        "onnxFile": f"models/{onnx_filename}",
        "publicPath": f"/models/{onnx_filename}",
        "onnxSha256": sha256,
        "inputName": input_name,
        "outputName": output_name,
        "featureNames": feature_names,
        "trainedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "seed": SEED,
        "syntheticDataProportion": 1.0,
        "baselineComparedAgainst": strongest_baseline_name,
        "retained": True,
        "retentionGate": gate,
        "metricsByHorizon": horizon_metrics,
    }


def main() -> None:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    rows = [json.loads(line) for line in DATASET_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]

    pv_desc = train_and_export_target(
        rows=rows,
        target_key="pv",
        target_label="pv_ac_watts",
        model_id="pv-gbdt-v1",
        onnx_filename="pv-forecast-v1.onnx",
        feature_names=manifest["pvFeatureNames"],
        preprocessing_version="pv-features-v1",
    )
    load_desc = train_and_export_target(
        rows=rows,
        target_key="load",
        target_label="load_watts",
        model_id="load-gbdt-v1",
        onnx_filename="load-forecast-v1.onnx",
        feature_names=manifest["loadFeatureNames"],
        preprocessing_version="load-features-v1",
    )

    registry = {
        "schemaVersion": "1.0.0",
        "datasetId": manifest["datasetId"],
        "datasetSha256": manifest["datasetSha256"],
        "syntheticDataProportion": manifest["syntheticDataProportion"],
        "models": [pv_desc, load_desc],
    }
    (MODELS_DIR / "registry.json").write_text(json.dumps(registry, indent=2) + "\n", encoding="utf-8")
    shutil.copy2(MODELS_DIR / "registry.json", PUBLIC_MODELS_DIR / "registry.json")
    print("Saved models/registry.json and ONNX artifacts to models/ and public/models/.")


if __name__ == "__main__":
    main()
