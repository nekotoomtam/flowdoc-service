"""Run against the dedicated workspace-guide lab on loopback."""
import json
import os
from urllib.parse import quote
from playwright.sync_api import expect, sync_playwright

root = 'http://127.0.0.1:5421'
guide = root+'/guide.html?company=A'
raw = root+'/guide/openapi.json?company=A'
tag = 'ดูคู่มือ API'
headers = {'Origin':root}

def login(browser, user, expected):
    context = browser.new_context()
    page = context.new_page()
    page.goto(guide)
    page.locator('[name=login]').fill(user)
    page.locator('[name=password]').fill(os.environ['GUIDE_LAB_PASSWORD'])
    page.locator('button').click()
    page.wait_for_url(guide)
    assert context.request.get(guide).status == expected
    assert context.request.get(raw).status == expected
    print(user, page.locator('select option').all_text_contents(), expected)
    return context, page

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge')
    assert browser.new_context().request.get(raw).status == 401
    owner, _ = login(browser,'A',200)
    may, page = login(browser,'May',403)
    public_paths = owner.request.get(raw).json()['paths']
    assert public_paths['/flowdoc/v1/templates/search']['post']['operationId'] == 'searchTemplates'
    assert '/flowdoc/v1/context' not in public_paths
    assert '/flowdoc/v1/templates/{templateId}/render' not in public_paths
    assert public_paths['/flowdoc/v1/templates/{templateId}/schema']['get']['operationId'] == 'getTemplateInputSchema'
    assert 'searchTemplates' not in may.request.get(raw).text()
    r = owner.request.post(root+'/api/companies/A/tags',headers=headers,data={'name':tag,'actions':['docs.read']})
    assert r.status in (201,409),(r.status,r.text())
    assignment = root+'/api/companies/A/members/May/tags/'+quote(tag)
    r = owner.request.put(assignment,headers=headers)
    assert r.status == 204,(r.status,r.text())
    page.reload()
    expect(page.locator('#api-searchTemplates .operation-title')).to_have_text('ค้นหาโครงเอกสาร')
    assert may.request.get(raw).status == 200
    expect(page.locator('#api-searchTemplates').get_by_role('button',name='คัดลอก cURL')).to_be_visible()
    payload = json.loads(page.locator('#documents-payload').inner_text())
    assert payload['data']['projectName'] == 'Shared project'
    assert len(payload['sections']) == 3
    assert all(entry['sectionKey'] and entry['instanceKey'] and entry['data']['title'] for entry in payload['sections'])
    command = page.locator('#documents-command').inner_text()
    assert '/documents' in command and 'Authorization: Bearer <DOCUMENT_TOKEN>' in command
    assert 'Doc-Key: contents-sections' in command and 'Document-Version: 1' in command
    page.locator('.exports summary').click()
    expect(page.locator('a[download]')).to_be_visible()
    page.goto(root+'/library.html?phase1=1&company=A')
    expect(page.locator('a[href="/guide.html?company=A"]')).to_be_visible()
    page.locator('a[href="/guide.html?company=A"]').click()
    page.locator('select').select_option('/guide.html')
    expect(page.locator('h1')).to_have_text('ยังไม่มีการเชื่อมต่อ')
    assert may.request.get(root+'/guide/openapi.json').status == 403
    assert may.request.get(raw.replace('company=A','company=unrelated')).status == 403
    print('May after grant: guide and JSON 200, library link visible')
    impact = owner.request.get(assignment+'/removal-impact')
    assert impact.ok,(impact.status,impact.text())
    r = owner.request.delete(assignment,headers=headers,data={'impactToken':impact.json()['impactToken']})
    assert r.status == 204,(r.status,r.text())
    assert page.goto(guide).status == 403
    assert may.request.get(raw).status == 403
    assert owner.request.get(raw).status == 200
    print('May after revocation: guide and JSON 403, owner JSON 200')
    browser.close()
