"""Evaluate column addressing on every table referenced by HiTab's pinned test split."""
import argparse
from collections import defaultdict
import hashlib
import io
import json
from pathlib import Path
import subprocess
from urllib.request import urlopen
import zipfile

ROOT = Path(__file__).resolve().parents[1]
REV = 'd179602662b490249baf068a76fbe4137029126e'
HASHES = {'tables.zip': 'c26f72f4a318c2a1a2c177f17d7cbc27db9e0bb4d30f0a7f53c037b0a15770b5',
          'test_samples.jsonl': 'cfb8296a23d4481757e1e9f63874085c90bc498386aa0b522c9ef3df65c1f339'}
EXTRA = {'dev_samples.jsonl': '567530ce270422d1f1bde767a732f5cb44ef2c717eacdfe43cb3ca6f990c2475',
         'train_samples.jsonl': '25a3d58025bbf69322b2caa0b28a565e9c2db6aa61a1541d97c5d3f2ecc1d0fd'}


def source(name):
    cache = ROOT / '.dsh-rsi' / 'hitab-d179602' / name
    if cache.is_file():
        data = cache.read_bytes()
    else:
        with urlopen(f'https://raw.githubusercontent.com/microsoft/HiTab/{REV}/data/{name}', timeout=60) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != (HASHES | EXTRA)[name]:
        raise ValueError('HiTab input hash mismatch')
    return data


def extract(table, tid, source_name):
    # Actor gets spreadsheet cells and real merge rectangles. Only the grader sees the annotated tree.
    h = table['top_header_rows_num']
    headers = table['texts'][:h]
    merges = [[m['first_row'], m['first_column'], min(m['last_row'], h - 1), m['last_column']]
              for m in table['merged_regions'] if m['first_row'] < h]
    columns = defaultdict(set)

    def visit(node, prefix):
        r, c = node['row_index'], node['column_index']
        name = headers[r][c].strip()
        path = (*prefix, name) if name else prefix
        for child in node['children']:
            visit(child, path)
        if not node['children'] and path:
            columns[path].add(c)

    for child in table['top_root']['children']:
        visit(child, ())
    queries = [{'path': list(path), 'expected': next(iter(ids)) if len(ids) == 1 else None}
               for path, ids in sorted(columns.items())]
    # A separate negative control per usable table: preserve a real leaf but supply an absent group.
    absent = '__absent_group__'
    while any(absent in row for row in headers):
        absent += '_'
    negative = [absent, queries[0]['path'][-1]] if queries else None
    return {'id': tid, 'source': source_name, 'headers': headers, 'merges': merges,
            'queries': queries, 'negative': negative}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('output', type=Path)
    p.add_argument('--confirmation', action='store_true', help='Use the second release on all previously untouched dev tables')
    args = p.parse_args()
    split = 'dev' if args.confirmation else 'test'
    samples = [json.loads(line) for line in source(split + '_samples.jsonl').splitlines()]
    ids = {s['table_id']: s['table_source'] for s in samples}
    if args.confirmation:
        used = {json.loads(line)['table_id'] for name in ('train_samples.jsonl', 'test_samples.jsonl')
                for line in source(name).splitlines()}
        if used.intersection(ids):
            raise ValueError('Confirmation tables overlap other splits')
    with zipfile.ZipFile(io.BytesIO(source('tables.zip'))) as archive:
        tables = [extract(json.loads(archive.read(f'tables/raw/{tid}.json')), tid, ids[tid]) for tid in sorted(ids)]
    payload = json.dumps(tables, separators=(',', ':')).encode()
    command = ['node', 'bench/hitab-columns.mjs']
    if args.confirmation:
        command.append('--confirmation')
    result = subprocess.run(command, cwd=ROOT, input=payload, capture_output=True, check=True)
    scores = json.loads(result.stdout)
    report = {'dataset': f'HiTab derived column-addressing task, official {split} table IDs',
              'revision': REV, 'files': HASHES | EXTRA if args.confirmation else HASHES, 'testQuestionsUsedForTableMembership': len(samples),
              'fixtureSHA256': hashlib.sha256(payload).hexdigest(), **scores}
    body = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    if args.output.exists():
        if json.loads(args.output.read_bytes()) != report:
            raise ValueError('Existing receipt differs from replay')
    else:
        with args.output.open('x', encoding='utf8') as f:
            f.write(body)
    print(json.dumps({k: scores[k] for k in ('tables','queries','arms','pairedTables','negativeControl')}))


if __name__ == '__main__':
    main()
