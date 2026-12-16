"""Contrato de las ramas estables mientras la única publicación es Beta 1."""
import json
from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[3]


class StableBranches(unittest.TestCase):
    def test_ci_sin_publicacion(self):
        ci = yaml.load((ROOT / '.github/workflows/main.yml').read_text(), Loader=yaml.BaseLoader)
        self.assertCountEqual(ci['on']['push']['branches'], ['main', 'dev'])
        self.assertIn('pull_request', ci['on'])
        self.assertEqual(ci['permissions'], {'contents': 'read'})
        self.assertIn('quality-gate', ci['jobs'])
        self.assertIn('e2e-smoke', ci['jobs'])
        self.assertNotIn('publish-game-server-image', ci['jobs'])
        for job in ci['jobs'].values():
            self.assertNotIn('write', job.get('permissions', {}).values())

    def test_vercel_sin_despliegues_por_git(self):
        config = json.loads((ROOT / 'apps/web/vercel.json').read_text())
        self.assertIs(config['git']['deploymentEnabled'], False)

    def test_reglas_de_las_tres_ramas(self):
        config = json.loads((ROOT / '.github/rulesets/ramas.json').read_text())
        self.assertEqual(config['target'], 'branch')
        self.assertEqual(config['enforcement'], 'active')
        self.assertEqual(config['bypass_actors'], [])
        refs = config['conditions']['ref_name']
        self.assertCountEqual(refs['include'], ['refs/heads/' + name for name in ('main', 'dev', 'beta1-demo')])
        self.assertEqual(refs['exclude'], [])
        rules = {r['type']: r.get('parameters') for r in config['rules']}
        self.assertIn('deletion', rules)
        self.assertIn('non_fast_forward', rules)
        pr = rules['pull_request']
        self.assertTrue(pr['required_review_thread_resolution'])
        self.assertEqual(pr['required_approving_review_count'], 0)
        self.assertFalse(pr['require_last_push_approval'])
        self.assertFalse(pr['require_code_owner_review'])
        checks = rules['required_status_checks']
        self.assertTrue(checks['strict_required_status_checks_policy'])
        jobs = yaml.load((ROOT / '.github/workflows/main.yml').read_text(), Loader=yaml.BaseLoader)['jobs']
        self.assertCountEqual(checks['required_status_checks'], [
            {'context': jobs[job]['name'], 'integration_id': 15368}
            for job in ('quality-gate', 'e2e-smoke')
        ])
