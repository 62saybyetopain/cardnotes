import sqlite3, sys, pathlib
p = pathlib.Path(sys.argv[1])
if not p.is_file():
    sys.exit(f"不是檔案或不存在: {p}")
c = sqlite3.connect(f"file:{p.as_posix()}?mode=ro", uri=True)
for (n,) in c.execute("select name from sqlite_master where type='table'").fetchall():
    for r in c.execute(f'pragma foreign_key_list("{n}")').fetchall():
        if r[2] == "tags":
            print("指向 tags 的表:", n, "欄位:", r[3], "刪除規則:", r[6])
print("question_relations SQL:", c.execute("select sql from sqlite_master where name='question_relations'").fetchone())
print("question_relations 筆數:", c.execute("select count(*) from question_relations").fetchone())
print("relation_patterns 筆數:", c.execute("select count(*) from relation_patterns").fetchone())
print("card_relations 筆數:", c.execute("select count(*) from card_relations").fetchone())
print("foreign_key_check:", c.execute("pragma foreign_key_check").fetchall())
