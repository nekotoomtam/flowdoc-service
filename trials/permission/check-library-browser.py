from playwright.sync_api import sync_playwright, expect
from pathlib import Path
import os,time
origin='http://127.0.0.1:5420'
accounts=dict(line.split() for line in Path(os.environ['PERSONAL_LOGIN_FILE']).read_text().splitlines())
key='proof-'+str(int(time.time()))
title='ใบส่งของ '+key
def login(page,who):
    page.goto(origin)
    page.get_by_label('ชื่อผู้ใช้').fill(who)
    page.get_by_label('รหัสผ่าน').fill(accounts[who])
    page.get_by_role('button',name='เข้าสู่ระบบ').click()
    expect(page.locator('.badge')).to_contain_text('พื้นที่ส่วนตัว · '+who)
def logout(page):
    page.goto(origin+'/library.html?phase1=1')
    page.get_by_role('button',name='ออกจากระบบ').click()
    expect(page.get_by_label('ชื่อผู้ใช้')).to_be_visible()
with sync_playwright() as p:
    def launch():return p.chromium.launch(channel='msedge')
    browser=launch()
    page=browser.new_page()
    login(page,'A')
    page.locator('#create-draft').click()
    f=page.locator('#new-document-form')
    for field,value in [('name',title),('key',key),('section','รายละเอียดใบส่งของ')]:
        f.locator('[name='+field+']').fill(value)
    f.get_by_role('button').click()
    with page.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/drafts')) as saved:
        page.locator('#save-structure').click(timeout=12000)
    assert saved.value.status==201,(saved.value.status,saved.value.text()[:500])
    draft=saved.value.json()['value']
    doc=draft['templateId']
    page.wait_for_url('**/*id=*')
    direct=page.url
    logout(page)
    browser.close()
    browser=launch()
    page=browser.new_page()
    login(page,'A')
    page.get_by_role('button',name='เปิดรายละเอียด '+title,exact=True).click()
    expect(page.locator('#title')).to_contain_text(title)
    stored=page.request.get(origin+'/api/editor-phase1/drafts/'+doc).json()['value']
    assert stored['definition']==draft['definition'] and stored['revision']==1
    logout(page);login(page,'B')
    assert not any(x['templateId']==doc for x in page.request.get(origin+'/api/editor-phase1/catalog').json()['items'])
    expect(page.locator('.card-open')).to_have_count(0)
    assert page.goto(direct).status==404
    assert page.request.get(origin+'/api/editor-phase1/drafts/'+doc).status==404
    denied=page.request.put(origin+'/api/editor-phase1/drafts/'+doc+'/structure',headers={'Origin':origin},data={'definition':stored['definition'],'expectedRevision':1,'idempotencyKey':'denied-check'})
    assert denied.status==404
    logout(page);login(page,'A')
    final=page.request.get(origin+'/api/editor-phase1/drafts/'+doc).json()['value']
    assert final['definition']==stored['definition'] and final['revision']==1
    print('PASS',title,doc,'revision',final['revision'],'B catalog empty; direct page/read/write 404')
    browser.close()
