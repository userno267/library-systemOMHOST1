# eval_baseline.py - popularity baseline on the same split as /evaluate
import random
from collections import Counter
import recommender as R

K = 3
random.seed(42)
train, test = R.split_train_test(ratio=0.2)

# Model (same scoring as /evaluate)
mp, mr = [], []
for u in test:
    res = R.precision_recall_at_k(u, train, test, K)
    if res:
        mp.append(res[0])
        mr.append(res[1])

# Popularity baseline, built from training data only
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

print(f"Model      Precision@{K} = {sum(mp)/len(mp):.4f}   Recall@{K} = {sum(mr)/len(mr):.4f}   users = {len(mp)}")
print(f"Popularity Precision@{K} = {sum(bp)/len(bp):.4f}   Recall@{K} = {sum(br)/len(br):.4f}   users = {len(bp)}")