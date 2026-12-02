# eval_forecast.py - walk-forward MAE: model vs last-month baseline
import sys

rows = [line.split() for line in sys.stdin if line.strip()]
months = [r[0] for r in rows]
y = [float(r[1]) for r in rows]

def linreg_predict(series):
    n = len(series)
    if n < 2:
        return series[-1] if series else 0.0
    x = list(range(n))
    mx, my = sum(x) / n, sum(series) / n
    sxx = sum((xi - mx) ** 2 for xi in x)
    sxy = sum((xi - mx) * (yi - my) for xi, yi in zip(x, series))
    slope = sxy / sxx if sxx else 0.0
    return max(0.0, slope * n + (my - slope * mx))

MIN_TRAIN = 3
err_model, err_last = [], []
for i in range(MIN_TRAIN, len(y)):
    pred = linreg_predict(y[:i])
    err_model.append(abs(pred - y[i]))
    err_last.append(abs(y[i - 1] - y[i]))
    print(f"{months[i]}  actual={y[i]:.0f}  model={pred:.1f}  last_month={y[i-1]:.0f}")

n = len(err_model)
print(f"\nMonths evaluated: {n}")
print(f"MAE model:        {sum(err_model)/n:.2f}")
print(f"MAE last month:   {sum(err_last)/n:.2f}")