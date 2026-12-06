import unittest
from unittest.mock import Mock, patch

from private_input_issue import authorized_uri
from private_input_receiver import Broker, Refused


class VaultDestination(unittest.TestCase):
    def test_only_an_exact_https_host_and_port_can_redeem_a_browser_item(self):
        origin = 'https://accounts.example.test'
        path = '/login'
        self.assertTrue(authorized_uri([{'uri': origin}], origin, path))
        self.assertTrue(authorized_uri([{'uri': origin + path, 'match': 3}], origin, path))
        for saved in [
            {'uri': 'https://example.test'},
            {'uri': 'https://accounts.example.test.evil.test'},
            {'uri': 'https://accounts.example.test:8443'},
            {'uri': 'http://accounts.example.test'},
            {'uri': origin + '/different', 'match': 3},
            {'uri': origin, 'match': 5},
        ]:
            with self.subTest(saved=saved):
                self.assertFalse(authorized_uri([saved], origin, path))
        self.assertFalse(authorized_uri([{'uri': origin}], 'http://127.0.0.1:8765', path))


class Grants(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch('private_input_receiver.os.getuid', return_value=1000))
        self.clock = Mock(return_value=100)
        self.target = Mock()
        self.target.fill.return_value = 'value_readback'
        self.broker = Broker(Mock(return_value=self.target), self.clock)

    def test_prepare_and_commit_are_operator_only(self):
        for operation, args in [('prepare', {'target': {}}), ('commit', {'ticket': 'unknown', 'value': 'dummy'})]:
            with self.assertRaisesRegex(Refused, 'not_authorized'):
                self.broker.dispatch(operation, args, 1000)
        self.broker.resolve_target.assert_not_called()

    def test_fills_once_on_the_original_target_and_returns_only_a_receipt(self):
        ticket = self.broker.dispatch('prepare', {'target': {}}, 0)['ticket']
        handle = self.broker.dispatch('commit', {'ticket': ticket, 'value': 'dummy-secret'}, 0)['grantRef']
        with self.assertRaisesRegex(Refused, 'not_authorized'):
            self.broker.dispatch('fill', {'grantRef': handle}, 0)
        self.assertEqual(self.broker.dispatch('fill', {'grantRef': handle}, 1000),
                         {'status': 'filled', 'reason': 'value_readback'})
        self.target.fill.assert_called_once_with('dummy-secret')
        with self.assertRaisesRegex(Refused, 'not_authorized'):
            self.broker.dispatch('fill', {'grantRef': handle}, 1000)

    def test_target_change_at_redemption_consumes_the_grant(self):
        ticket = self.broker.dispatch('prepare', {'target': {}}, 0)['ticket']
        handle = self.broker.dispatch('commit', {'ticket': ticket, 'value': 'dummy-secret'}, 0)['grantRef']
        self.target.check.side_effect = Refused('wrong_window')
        with self.assertRaisesRegex(Refused, 'wrong_window'):
            self.broker.dispatch('fill', {'grantRef': handle}, 1000)
        with self.assertRaisesRegex(Refused, 'not_authorized'):
            self.broker.dispatch('fill', {'grantRef': handle}, 1000)
        self.target.fill.assert_not_called()

    def test_expiry_discards_material_without_browser_or_desktop_input(self):
        ticket = self.broker.dispatch('prepare', {'target': {}}, 0)['ticket']
        handle = self.broker.dispatch('commit', {'ticket': ticket, 'value': 'dummy-secret'}, 0)['grantRef']
        self.clock.return_value = 1000
        self.broker.sweep()
        self.assertFalse(self.broker.grants)
        with self.assertRaisesRegex(Refused, 'not_authorized'):
            self.broker.dispatch('fill', {'grantRef': handle}, 1000)
        self.target.fill.assert_not_called()

    def test_target_is_checked_again_before_accepting_a_credential(self):
        ticket = self.broker.dispatch('prepare', {'target': {}}, 0)['ticket']
        self.target.check.side_effect = Refused('wrong_window')
        with self.assertRaisesRegex(Refused, 'wrong_window'):
            self.broker.dispatch('commit', {'ticket': ticket, 'value': 'dummy-secret'}, 0)
        self.assertFalse(self.broker.grants)


if __name__ == '__main__':
    unittest.main()
