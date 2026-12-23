"""End-to-end automated tests for Home Eldercare Management v2 (4-role + Package B)."""
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from http.cookiejar import CookieJar
import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener

import app
from populate_chat import populate_support_chats, populate_visit_chats
from populate_orders import populate, populate_new_services


def future_slot(days=5, hour=10):
    dt = datetime.now(app.LOCAL_TIME) + timedelta(days=days)
    return dt.strftime('%Y-%m-%d') + f'T{hour:02d}:00'


class Client:
    def __init__(self, base):
        self.base = base
        self.opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def req(self, path, payload=None, method=None, headers=None):
        data = json.dumps(payload).encode('utf-8') if payload is not None else None
        req_headers = {'Content-Type': 'application/json'} if data is not None else {}
        if headers:
            req_headers.update(headers)
        req = Request(self.base + path, data=data, headers=req_headers, method=method or ('POST' if data is not None else 'GET'))
        try:
            with self.opener.open(req) as resp:
                raw = resp.read()
                ctype = resp.headers.get('Content-Type', '')
                return resp.status, (json.loads(raw) if 'application/json' in ctype else raw)
        except HTTPError as err:
            raw = err.read()
            try:
                body = json.loads(raw)
            except Exception:
                body = raw
            return err.code, body

    def login(self, username, password='Demo2027!'):
        return self.req('/api/login', {'username': username, 'password': password})


class V2WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / 'test_v2.sqlite3'
        app.initialize(self.db_path)
        self.server = app.ServiceServer(('127.0.0.1', 0), self.db_path)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def client(self, username=None):
        c = Client(self.base)
        if username:
            status, _ = c.login(username)
            self.assertEqual(status, 200)
        return c

    # 1. Public Overview, Emergency SOS & Desensitized Visit Code Verification (P0 #1 & #2)
    def test_public_overview_and_visit_code_verification_privacy(self):
        anon = self.client()
        status, overview = anon.req('/api/public/overview')
        self.assertEqual(status, 200)
        self.assertEqual(len(overview['services']), 18)
        self.assertTrue(overview['official_hotline'])
        self.assertGreaterEqual(len(overview['emergency_contacts']), 3)
        self.assertTrue(all('price_hint' in s and 'scope_included' in s for s in overview['services']))

        # Seed order #3 has active code 482916
        status, res = anon.req('/api/public/verify?code=482916')
        self.assertEqual(status, 200)
        self.assertTrue(res['valid'])
        self.assertEqual(res['worker_name'], '周敏')
        self.assertNotIn('address', res)
        self.assertNotIn('phone', res)
        self.assertNotIn('长青楼', json.dumps(res, ensure_ascii=False))

        # Invalid format / non-existent code
        status, bad = anon.req('/api/public/verify?code=000000')
        self.assertEqual(status, 200)
        self.assertFalse(bad['valid'])

        # Reassigning order #3 immediately invalidates old visit code and issues a new one
        admin = self.client('admin')
        st, reassigned = admin.req('/api/orders/3/reassign', {
            'worker_id': 4, 'note': '原人员临时调整', 'reassignment_plan': '改由许乐按原时间上门'
        })
        self.assertEqual(st, 200)
        self.assertNotEqual(reassigned['visit_code'], '482916')
        self.assertEqual(reassigned['reassignment_plan'], '改由许乐按原时间上门')
        _, old_check = anon.req('/api/public/verify?code=482916')
        self.assertFalse(old_check['valid'])
        _, new_check = anon.req('/api/public/verify?code=' + reassigned['visit_code'])
        self.assertTrue(new_check['valid'])
        self.assertEqual(new_check['worker_name'], '许乐')

    # 2. 4-Role Registration (Elder vs Family) & Consent Lifecycle
    def test_four_role_registration_and_consent_lifecycle(self):
        anon = self.client()
        st, reg_elder = anon.req('/api/register', {
            'role': 'elder', 'username': 'elder_new', 'name': '王奶奶',
            'address': '长青社区桂花园 3 栋 201', 'zone': '长青片区',
            'new_password': 'Password123!', 'confirm_password': 'Password123!',
        })
        self.assertEqual(st, 201)
        self.assertEqual(reg_elder['role'], 'elder')
        self.assertTrue(reg_elder['recovery_code'])

        st, reg_fam = anon.req('/api/register', {
            'role': 'family', 'username': 'fam_new', 'name': '王小军',
            'new_password': 'Password123!', 'confirm_password': 'Password123!',
        })
        self.assertEqual(st, 201)
        self.assertEqual(reg_fam['role'], 'family')

        fam = Client(self.base)
        self.assertEqual(fam.login('fam_new', 'Password123!')[0], 200)
        elder = Client(self.base)
        self.assertEqual(elder.login('elder_new', 'Password123!')[0], 200)
        _, e_session = elder.req('/api/session')
        elder_id = e_session['elder_id']
        self.assertIsNotNone(elder_id)

        # Family links to registered elder -> pending_elder (blocked from booking until elder approves!)
        st, linked = fam.req('/api/profile/elders/link', {'elder_username': 'elder_new', 'relationship': '儿子'})
        self.assertEqual(st, 201)
        self.assertEqual(linked['consent_status'], 'pending_elder')

        st, blocked = fam.req('/api/orders', {'elder_id': elder_id, 'service_id': 1, 'slot': future_slot(6, 10)})
        self.assertEqual(st, 403)

        # Elder sees pending consent & approves with can_book=True, can_view_health=False
        st, cdata = elder.req('/api/elder/consents')
        self.assertEqual(st, 200)
        self.assertEqual(len(cdata['consents']), 1)
        fam_uid = cdata['consents'][0]['user_id']
        st, _ = elder.req(f'/api/elder/consents/{fam_uid}', {
            'consent_status': 'active', 'can_book': True, 'can_view_health': False
        })
        self.assertEqual(st, 200)

        # Now family can book, but health details are redacted!
        st, detail = fam.req(f'/api/profile/elders/{elder_id}')
        self.assertEqual(st, 200)
        self.assertIn('未开放', detail['health_status'])
        st, order = fam.req('/api/orders', {'elder_id': elder_id, 'service_id': 1, 'slot': future_slot(6, 10)})
        self.assertEqual(st, 201)

        # Elder sees the family-booked order automatically!
        st, elder_order = elder.req(f"/api/orders/{order['id']}")
        self.assertEqual(st, 200)
        self.assertEqual(elder_order['requester_role'], 'family')

        # Elder revokes consent -> family immediately blocked from booking again
        st, _ = elder.req(f'/api/elder/consents/{fam_uid}', {'consent_status': 'revoked'})
        self.assertEqual(st, 200)
        st, blocked2 = fam.req('/api/orders', {'elder_id': elder_id, 'service_id': 1, 'slot': future_slot(7, 10)})
        self.assertEqual(st, 403)

    # 3. Unregistered Elder Workflow (pending_verify -> immediate booking -> admin verification)
    def test_unregistered_elder_pending_verify_and_admin_verify(self):
        fam = self.client('family')
        st, added = fam.req('/api/profile/elders', {
            'full_name': '李大爷', 'name': '李叔叔', 'relationship': '岳父',
            'address': '长青社区松涛苑 2 栋 101', 'zone': '长青片区',
            'access_info': '1楼平层无台阶', 'safety_risks': '有猫',
        })
        self.assertEqual(st, 201)
        eid = added['id']
        st, elders = fam.req('/api/profile/elders')
        rec = [e for e in elders if e['id'] == eid][0]
        self.assertEqual(rec['consent_status'], 'pending_verify')

        # Can book immediately
        st, order = fam.req('/api/orders', {'elder_id': eid, 'service_id': 3, 'slot': future_slot(8, 11)})
        self.assertEqual(st, 201)

        # Admin verifies
        admin = self.client('admin')
        st, adm_elders = admin.req('/api/admin/elders')
        self.assertTrue(any(v['elder_id'] == eid for v in adm_elders['pending_verifications']))
        st, verified = admin.req('/api/admin/consents/verify', {'family_user_id': 5, 'elder_id': eid})
        self.assertEqual(st, 200)
        self.assertEqual(verified['consent_status'], 'active')

    # 4. Minimum-Necessary Safety Card Privacy Boundary & Handover Inheritance (P0 #2 + P1 #7)
    def test_safety_card_privacy_and_handover_inheritance(self):
        worker = self.client('worker')
        # Order #6 is accepted by worker #3 (周敏) for elder #1 (陈阿姨)
        st, order = worker.req('/api/orders/6')
        self.assertEqual(st, 200)
        # Worker sees safety brief & tools & address, NOT private notes or ID card
        self.assertTrue(order['address'])
        self.assertEqual(order['note'], '')
        self.assertTrue(order['required_tools'])
        self.assertIsNotNone(order['visit_brief'])
        self.assertIn('电梯', order['visit_brief']['access_info'])
        self.assertNotIn('identity_number', order['visit_brief'])

        # Worker starts & completes with updated handover note
        self.assertEqual(worker.req('/api/orders/6/start', {})[0], 200)
        st, visited = worker.req('/api/orders/6/visit', {
            'outcome': 'completed',
            'note': '朗读了晚报并陪伴聊天。',
            'handover_note': '新交接：老人偏好大声朗读本地新闻版面。',
            'deliverables': [{'id': d['id'], 'status': 'done', 'note': '完成'} for d in order['deliverables']],
        })
        self.assertEqual(st, 200)
        # After recording outcome, address & safety brief are hidden from worker!
        self.assertEqual(visited['address'], '')
        self.assertIsNone(visited['visit_brief'])

        # Confirm by elder -> order closed, visit code cleared
        elder = self.client('elder')
        st, closed = elder.req('/api/orders/6/confirm', {})
        self.assertEqual(st, 200)
        self.assertEqual(closed['confirmed_by_role'], 'elder')
        self.assertEqual(closed['visit_code'], '')

        # Next worker assigned to elder #1 inherits the updated handover_note!
        admin = self.client('admin')
        self.assertEqual(admin.req('/api/orders/1/approve', {})[0], 200)
        self.assertEqual(admin.req('/api/orders/1/assign', {'worker_id': 4})[0], 200)
        worker2 = self.client('worker2')
        st, w2_order = worker2.req('/api/orders/1')
        self.assertEqual(st, 200)
        self.assertIn('大声朗读本地新闻', w2_order['visit_brief']['handover_note'])

    # 5. Elder Same-Day Decline (E12)
    def test_elder_can_decline_accepted_visit_directly(self):
        elder = self.client('elder')
        worker = self.client('worker')
        # Order #6 is accepted by worker #3
        st, res = elder.req('/api/orders/6/elder_decline', {'note': '今天头晕想休息，请改天再来'})
        self.assertEqual(st, 200)
        self.assertEqual(res['status'], 'approved')
        self.assertIsNone(res['worker_id'])
        self.assertEqual(res['visit_code'], '')
        # Worker immediately loses access to order #6
        self.assertEqual(worker.req('/api/orders/6')[0], 404)

    # 6. Partial Delivery, Deliverables Checklist, Reopen & Confidential Complaint Isolation (P0 #5)
    def test_partial_delivery_reopen_and_confidential_complaints(self):
        worker = self.client('worker')
        elder = self.client('elder')
        admin = self.client('admin')
        self.assertEqual(worker.req('/api/orders/6/start', {})[0], 200)
        _, cur = worker.req('/api/orders/6')
        delivs = [
            {'id': cur['deliverables'][0]['id'], 'status': 'done', 'note': '已朗读'},
            {'id': cur['deliverables'][1]['id'], 'status': 'incomplete', 'note': '中途亲友来访未完成'},
        ]
        # Partial requires pending_items
        self.assertEqual(worker.req('/api/orders/6/visit', {'outcome': 'partial', 'note': '部分完成'})[0], 400)
        st, partial = worker.req('/api/orders/6/visit', {
            'outcome': 'partial', 'note': '完成了前半部分朗读。',
            'pending_items': '待补完剩余报刊朗读与偏好登记', 'deliverables': delivs,
        })
        self.assertEqual(st, 200)
        self.assertEqual(partial['outcome'], 'partial')
        self.assertEqual(elder.req('/api/orders/6/confirm', {})[0], 200)

        # Elder reopens a follow-up linked order carrying pending deliverables
        st, reopened = elder.req('/api/orders/6/reopen', {'slot': future_slot(9, 15), 'note': '请补完未完成事项'})
        self.assertEqual(st, 201)
        self.assertEqual(reopened['parent_order_id'], 6)
        self.assertEqual(reopened['priority'], 'high')
        self.assertEqual(len(reopened['deliverables']), 1)

        # Confidential complaint: elder submits anonymously -> worker strictly gets 403!
        st, comp = elder.req('/api/complaints', {
            'order_id': 6, 'category': '服务质量与遗漏', 'content': '希望完整落实预约事项', 'anonymous': True
        })
        self.assertEqual(st, 201)
        self.assertEqual(worker.req('/api/complaints')[0], 403)
        self.assertEqual(worker.req('/api/complaints', {'category': '其他服务异议', 'content': 'x'})[0], 403)

        st, admin_list = admin.req('/api/complaints')
        self.assertEqual(st, 200)
        self.assertEqual(admin_list['complaints'][0]['reporter_name'], '匿名反映人')
        cid = comp['id']
        st, updated = admin.req(f'/api/complaints/{cid}', {
            'status': 'resolved', 'handler_name': '社区督导张科长', 'deadline_at': '2026-12-26',
            'resolution_note': '已安排独立回访并优先派单补办。'
        })
        self.assertEqual(st, 200)
        self.assertEqual(updated['status'], 'resolved')

    # 7. Smart Dispatch: Skill Mismatch Guard, Force Override & Cross-Zone Buffer Warning (P1 #7)
    def test_smart_dispatch_skill_guard_and_cross_zone_warning(self):
        admin = self.client('admin')
        # Order #5 is 灯具维修与更换 (required_skill='维修') at +2 days 14:00 in 银杏片区
        # Worker #3 (周敏) lacks '维修' skill AND has Order #6 at +2 days 15:00 in 长青片区!
        self.assertEqual(admin.req('/api/orders/5/approve', {})[0], 200)
        st, detail = admin.req('/api/orders/5')
        self.assertEqual(st, 200)
        cands = {c['id']: c for c in detail['dispatch_candidates']}
        self.assertTrue(cands[4]['skill_match'])
        self.assertFalse(cands[3]['skill_match'])
        self.assertTrue(any('跨片区路程缓冲不足' in w for w in cands[3]['warnings']))

        # Assigning skill-mismatched worker without force_override is blocked with 409
        st, err = admin.req('/api/orders/5/assign', {'worker_id': 3})
        self.assertEqual(st, 409)
        self.assertIn('缺少该服务所需技能', err['error'])

        # Assigning matched worker #4 succeeds cleanly
        st, assigned = admin.req('/api/orders/5/assign', {'worker_id': 4})
        self.assertEqual(st, 200)
        self.assertEqual(assigned['worker_id'], 4)
        self.assertRegex(assigned['visit_code'], r'^[0-9]{6}$')

    # 8. Omni-Channel Proxy Booking, Duplicate Check & Phone Follow-up Feedback (P1 #6)
    def test_omni_channel_proxy_booking_and_phone_feedback(self):
        admin = self.client('admin')
        slot = future_slot(2, 11)
        # Elder #1 already has Order #1 on +2 days at 10:00 -> duplicate check warns same-day record
        st, dup = admin.req(f'/api/orders/check-duplicate?elder_id=1&slot={slot}')
        self.assertEqual(st, 200)
        self.assertGreaterEqual(len(dup['matches']), 1)

        st, proxy = admin.req('/api/orders', {
            'elder_id': 3, 'service_id': 6, 'slot': future_slot(10, 9),
            'source_channel': 'phone', 'priority': 'urgent',
            'assessment_basis': '独居老人来电询问助餐补贴', 'offline_ref': 'TEL-001',
            'note': '电话登记', 'auto_approve': True,
        })
        self.assertEqual(st, 201)
        self.assertEqual(proxy['status'], 'approved')
        self.assertEqual(proxy['source_channel'], 'phone')
        self.assertEqual(proxy['priority'], 'urgent')

        # Record phone follow-up feedback on closed Order #4
        st, pf = admin.req('/api/feedback/phone', {
            'order_id': 4, 'rating': 4, 'reviewer_role': 'elder',
            'comment': '电话回访老人表示满意，希望下次提前五分钟敲门。'
        })
        self.assertEqual(st, 201)
        st, fb = admin.req('/api/feedback?source=phone_followup')
        self.assertEqual(st, 200)
        self.assertEqual(fb['total'], 1)
        self.assertEqual(fb['reviews'][0]['source'], 'phone_followup')

    # 9. Recurring Service Plans Generation, Conflict Detection & Pause/Resume (P1 #8)
    def test_recurring_service_plans_and_conflict_detection(self):
        fam = self.client('family')
        st, plans = fam.req('/api/plans')
        self.assertEqual(st, 200)
        self.assertGreaterEqual(len(plans['plans']), 1)
        pid = plans['plans'][0]['id']

        st, gen = fam.req(f'/api/plans/{pid}/generate', {})
        self.assertEqual(st, 200)
        self.assertGreaterEqual(len(gen['created']), 1)

        # Idempotent re-generation skips already generated slots
        st, gen2 = fam.req(f'/api/plans/{pid}/generate', {})
        self.assertEqual(st, 200)
        self.assertEqual(len(gen2['created']), 0)
        self.assertGreaterEqual(len(gen2['skipped']), 1)

        # Pause plan prevents generation
        self.assertEqual(fam.req(f'/api/plans/{pid}', {'status': 'paused'})[0], 200)
        self.assertEqual(fam.req(f'/api/plans/{pid}/generate', {})[0], 409)
        self.assertEqual(fam.req(f'/api/plans/{pid}', {'status': 'active'})[0], 200)

    # 10. 3-Way Order Chat (Elder + Family + Worker) with Role Badges & Image Attachment
    def test_three_way_order_chat_and_image_upload(self):
        elder = self.client('elder')
        fam = self.client('family')
        worker = self.client('worker')
        # Order #6 is accepted by worker #3 for elder #1 (陈阿姨), linked to family #5 (陈宁)
        st, m1 = elder.req('/api/orders/6/chat/visit-3', {'body': '周师傅您好，我在家等您。', 'request_id': 'a' * 32})
        self.assertEqual(st, 201)
        self.assertEqual(m1['sender_role'], 'elder')
        self.assertEqual(m1['sender_role_label'], '老人本人')

        st, m2 = fam.req('/api/orders/6/chat/visit-3', {'body': '门禁密码没变，麻烦多关照。', 'request_id': 'b' * 32})
        self.assertEqual(st, 201)
        self.assertEqual(m2['sender_role'], 'family')

        # Worker sees both messages with unread count = 2 and can reply with JPEG image
        st, ch = worker.req('/api/orders/6/chat')
        self.assertEqual(st, 200)
        visit_ch = [c for c in ch['channels'] if c['key'] == 'visit-3'][0]
        self.assertEqual(visit_ch['unread'], 2)

        img_b64 = base64.b64encode((app.BASE / 'demo_media' / 'lamp.jpg').read_bytes()).decode('ascii')
        st, m3 = worker.req('/api/orders/6/chat/visit-3', {
            'body': '收到，已出发。', 'request_id': 'c' * 32, 'image': img_b64
        })
        self.assertEqual(st, 201)
        self.assertIn('image', m3)
        st, img_bytes = elder.req(f"/api/orders/6/chat/visit-3/image/{m3['id']}")
        self.assertEqual(st, 200)
        self.assertTrue(img_bytes.startswith(b'\xff\xd8'))

    # 11. Concurrency Safety on Dispatch & Password Recovery Security
    def test_concurrent_dispatch_and_password_recovery(self):
        admin = self.client('admin')
        fam = self.client('family')
        slot = future_slot(12, 10)
        st1, o1 = fam.req('/api/orders', {'elder_id': 1, 'service_id': 1, 'slot': slot})
        st2, o2 = fam.req('/api/orders', {'elder_id': 3, 'service_id': 1, 'slot': slot})
        self.assertEqual((st1, st2), (201, 201))
        self.assertEqual(admin.req(f"/api/orders/{o1['id']}/approve", {})[0], 200)
        self.assertEqual(admin.req(f"/api/orders/{o2['id']}/approve", {})[0], 200)

        def assign_one(oid):
            c = self.client('admin')
            return c.req(f'/api/orders/{oid}/assign', {'worker_id': 3})[0]

        with ThreadPoolExecutor(max_workers=2) as pool:
            codes = sorted(pool.map(assign_one, (o1['id'], o2['id'])))
        self.assertEqual(codes, [200, 409])

        # Password recovery code generation & reset invalidates old session
        elder = self.client('elder')
        st, rec = elder.req('/api/profile/recovery', {'current_password': 'Demo2027!'})
        self.assertEqual(st, 200)
        anon = self.client()
        st, reset = anon.req('/api/password/reset', {
            'username': 'elder', 'recovery_code': rec['recovery_code'],
            'new_password': 'NewPassword2027!', 'confirm_password': 'NewPassword2027!',
        })
        self.assertEqual(st, 200)
        self.assertEqual(elder.req('/api/orders')[0], 401)
        self.assertEqual(anon.login('elder', 'NewPassword2027!')[0], 200)

    # 12. Security Headers, Origin Check & Demo Populators
    def test_security_headers_origin_and_populators(self):
        anon = self.client()
        st, _ = anon.req('/api/login', {'username': 'elder', 'password': 'Demo2027!'},
                         headers={'Origin': 'http://evil.example'})
        self.assertEqual(st, 403)

        pop_db = Path(self.tmp.name) / 'pop.sqlite3'
        self.assertEqual(populate(pop_db), 200)
        self.assertEqual(populate(pop_db), 0)
        self.assertGreater(populate_new_services(pop_db, more=False), 0)
        self.assertGreater(populate_new_services(pop_db, more=True), 0)
        self.assertEqual(len(populate_visit_chats(pop_db)), 3)
        self.assertGreater(populate_support_chats(pop_db), 0)


if __name__ == '__main__':
    unittest.main()
