from pathlib import Path
import os, subprocess
from playwright.sync_api import sync_playwright, expect

origin = 'http://127.0.0.1:' + os.environ['PERMISSION_TRIAL_PORT']
passwords = dict(line.split() for line in Path(os.environ['TRIAL_LOGIN_FILE']).read_text().splitlines())
server = subprocess.Popen(['node', 'trials/permission/web-server.mjs'])
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='msedge')
        def call(context, method, path, status, data=None):
            response = context.request.fetch(origin+path, method=method, data=data, headers={'Origin':origin})
            assert response.status == status, (path, response.status, response.text()[:200])
            return response
        def login(name):
            context = browser.new_context()
            call(context,'POST','/login',204,{'login':name,'password':passwords[name]})
            return context
        owner, lead, may = [login(name) for name in ['A','Lead','May']]
        def remove_direct(path):
            impact = call(owner,'GET',path+'/removal-impact',200).json()
            call(owner,'DELETE',path,204,{'impactToken':impact['impactToken']})
        team = '/management/members/May/tags/reviewer'
        direct = '/api/companies/A/members/May/tags/reviewer'
        viewer = '/api/companies/A/members/May/tags/viewer'
        call(lead,'PUT',team,204)
        call(owner,'POST','/api/companies/A/invitations',201,{'login':'May'})
        invite = call(may,'GET','/api/invitations',200).json()['items'][0]['id']
        call(may,'POST','/api/invitations/'+invite+'/accept',204)
        call(owner,'PUT',direct,204)
        page = may.new_page()
        page.on('pageerror',lambda error: print('Page error:',ascii(str(error)),flush=True))
        page.goto(origin+'/library.html?phase1=1')
        page.locator('.workspace-picker summary').click()
        page.get_by_role('link',name='บริษัท A',exact=True).click()
        page.get_by_role('button',name='เปิดโครงเอกสาร ใบส่งของบริษัท A').click()
        expect(page.locator('#title')).to_have_text('ใบส่งของบริษัท A')
        button = page.get_by_role('button',name='ยืนยันตรวจร่าง')
        def review(expected):
            with page.expect_response(lambda r:r.url.endswith('/reviews') and r.request.method=='POST') as event:
                button.click()
            assert event.value.status == expected,(event.value.status,event.value.text())
        review(201)
        call(lead,'DELETE',team,204)
        review(200)
        page.locator('#editor-library-link').click()
        page.get_by_role('button',name='เปิดโครงเอกสาร ใบส่งของเพิ่มเติม').click()
        expect(page.locator('#title')).to_have_text('ใบส่งของเพิ่มเติม')
        review(201)
        call(owner,'PUT',viewer,204)
        remove_direct(direct)
        review(403)
        expect(page.get_by_text('สิทธิ์ตรวจร่างถูกถอนแล้ว',exact=True)).to_be_visible()
        expect(button).to_be_disabled()
        from urllib.parse import urlsplit,parse_qs
        template = parse_qs(urlsplit(page.url).query)['id'][0]
        company_spaces = [s for s in call(may,'GET','/api/workspaces',200).json()['items'] if s.get('company')=='A']
        assert len(company_spaces)==1 and company_spaces[0]['actions']==['view']
        draft_path = '/api/companies/A/drafts/'+template
        snapshot = call(may,'GET',draft_path,200).json()['value']
        assert snapshot['templateId']==template and snapshot['canReview'] is False
        page.goto(origin+'/library.html?phase1=1')
        page.locator('.workspace-picker summary').click()
        page.get_by_role('link',name='บริษัท A',exact=True).click()
        page.get_by_role('button',name='เปิดโครงเอกสาร ใบส่งของเพิ่มเติม').click()
        expect(page.locator('#title')).to_have_text('ใบส่งของเพิ่มเติม')
        assert parse_qs(urlsplit(page.url).query)['id']==[template]
        expect(button).to_be_visible()
        expect(button).to_be_disabled()
        call(may,'POST',draft_path+'/reviews',403,{'revision':snapshot['revision']})
        print('Viewer only: A visible once, same draft reopened, stale Editor POST 403, new Editor disabled, direct POST 403')
        # Regression: removing the final view grant still blocks reopening the draft.
        remove_direct(viewer)
        call(may,'GET','/api/companies/A/drafts/'+template,404)
        call(may,'GET','/api/companies/A/catalog',403)
        assert page.reload().status == 404
        print('Edge: both grants 201; A only retry 200 and new review 201; neither 403 on open Editor, reload 404')
        browser.close()
finally:
    server.terminate()
    server.wait()
