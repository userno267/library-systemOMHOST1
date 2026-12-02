# eval_baseline.py - model vs popularity baseline on the SAME seeded split
from collections import Counter
import recommender as R

K = 3
SEED = 42

# One split for both the model and the baseline
train, test, _ = R.build_eval_split(ratio=0.2, seed=SEED)

# Model: trained on training borrows only (see R.evaluate)
model = R.evaluate(k=K, seed=SEED)

# Popularity baseline: most-borrowed books in the TRAINING data
pop = Counter()
for books in train.values():
    pop.update(books)
ranked = [b for b, _ in pop.most_common()]

bp, br = [], []
for u in test:
    tr, te = set(train[u]), set(test[u])
    if not tr or not te:
        continue
    recs = [b for b in ranked if b not in tr][:K]
    hits = len(set(recs) & te)
    bp.append(hits / K)
    br.append(hits / len(te))

print(f"\n=== Seed {SEED}, k={K} ===")
print(f"Model      Precision@{K} = {model['Precision@K']:.4f}   Recall@{K} = {model['Recall@K']:.4f}   users = {model['Users_Evaluated']}")
print(f"Popularity Precision@{K} = {sum(bp)/len(bp):.4f}   Recall@{K} = {sum(br)/len(br):.4f}   users = {len(bp)}")