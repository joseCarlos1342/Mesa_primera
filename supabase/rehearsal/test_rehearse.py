"""Regresiones de la carga del ensayo. Solo volcados sintéticos en memoria."""
import unittest

from supabase.rehearsal import rehearse


class DatosDelEnsayo(unittest.TestCase):
    def test_conserva_los_dos_formatos_copy_y_las_secuencias(self):
        for schema in ('public', '"public"'):
            with self.subTest(schema=schema):
                data = (f'COPY {schema}."example" ("id") FROM stdin;\n7\n\\.\n'
                        f'SELECT pg_catalog.setval(\'{schema}."example_seq"\', 7, true);\n')
                self.assertEqual(rehearse.public_data(data), data)

    def test_no_incluye_credenciales_ni_objetos_gestionados(self):
        for schema in ('auth', '"auth"'):
            with self.subTest(schema=schema):
                user = '11111111-1111-1111-1111-111111111111'
                dump = (f'COPY {schema}.users (email, id) FROM stdin;\nficticio\t{user}\n\\.\n'
                        'COPY storage.objects (name) FROM stdin;\narchivo\n\\.\n'
                        'COPY "public"."example" ("id") FROM stdin;\n\\.\n')
                self.assertEqual(rehearse.auth_user_ids(dump), [user])
                self.assertEqual(rehearse.public_data(dump), 'COPY "public"."example" ("id") FROM stdin;\n\\.\n')

    def test_la_restauracion_exige_cobertura_de_las_tablas_incluso_vacias(self):
        data = 'COPY public.one (id) FROM stdin;\n\\.\n'
        with self.assertRaises(SystemExit):
            rehearse.public_data(data, required={'one', 'two'})
        complete = data + 'COPY "public"."two" ("id") FROM stdin;\n1\n\\.\n'
        self.assertEqual(rehearse.public_data(complete, required={'one', 'two'}), complete)

    def test_una_entrada_truncada_o_sin_copy_no_puede_validar_un_respaldo(self):
        for dump in ('', 'SET statement_timeout = 0;\n', 'INSERT INTO public.example VALUES (1);\n',
                     'COPY "public"."example" ("id") FROM stdin;\n42\n'):
            with self.subTest(size=len(dump)), self.assertRaises(SystemExit):
                rehearse.public_data(dump)


class SeparacionDeCampana(unittest.TestCase):
    def test_integridad_de_fichas_solo_en_beta(self):
        destinos = []

        def registrar(nombre, _sql, db='postgres'):
            if ('20261229115139_beta1_integridad_partidas.sql' in nombre
                    or '20261229120846_beta1_revision_alertas.sql' in nombre):
                destinos.append(db)

        rehearse.apply_migrations(registrar, '20261204000000', stable_db='postgres', beta_db='demo')
        self.assertEqual(destinos, ['demo', 'demo'])

    def test_referencias_se_aplican_solo_al_clon_de_beta(self):
        destinos = []

        def registrar(nombre, _sql, db='postgres'):
            if '20261216023333_referencias_beta1.sql' in nombre:
                destinos.append(db)

        rehearse.apply_migrations(registrar, '20261204000000', stable_db='postgres', beta_db='demo')
        self.assertEqual(destinos, ['demo'])


class EsquemaRestaurado(unittest.TestCase):
    def test_agrupacion_de_between_no_cambia_el_control(self):
        original = b'    CONSTRAINT limite CHECK ((((valor >= 1) AND (valor <= 10)) AND ((valor % 2) = 0)))'
        restored = b'    CONSTRAINT limite CHECK (((valor >= 1) AND (valor <= 10) AND ((valor % 2) = 0)))'
        baseline = rehearse.schema_hash(original)
        self.assertEqual(baseline, rehearse.schema_hash(restored))
        for change in (b'<= 11', b'< 10'):
            self.assertNotEqual(baseline, rehearse.schema_hash(restored.replace(b'<= 10', change)))
        self.assertNotEqual(baseline, rehearse.schema_hash(restored.replace(b'AND', b'OR', 1)))
        self.assertNotEqual(baseline, rehearse.schema_hash(restored.replace(b'% 2', b'% 3')))

    def test_ignora_claves_aleatorias_de_pg_dump_pero_detecta_permisos(self):
        ddl = b'\\restrict xyz123\nGRANT SELECT ON public.sample TO authenticated;\n\\unrestrict xyz123'
        self.assertEqual(rehearse.schema_hash(ddl), rehearse.schema_hash(ddl.replace(b'xyz123', b'abc456')))
        self.assertNotEqual(rehearse.schema_hash(ddl), rehearse.schema_hash(ddl.replace(b'authenticated', b'anon')))


if __name__ == '__main__':
    unittest.main()
