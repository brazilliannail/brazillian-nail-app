# Integração ChatGPT — plano inicial (somente leitura)

Status: planejamento; nenhuma API publicada ou conexão operacional criada.

## Objetivo
Permitir que Rosângela consulte, em português e por voz, a agenda, os atendimentos, os recebimentos e os indicadores do Brazillian Nail. A fase inicial é estritamente de leitura. Criação, remarcação, cancelamento e operações financeiras ficam para uma fase posterior, com confirmação explícita.

## Código existente verificado
- `src/lib/agenda-actions.ts`: ações internas de criação, atualização, status e reagendamento; valida expediente e conflitos.
- `src/lib/atendimentos-actions.ts`: registros de atendimento, serviços, pagamentos e estornos.
- `src/lib/auth/authorization.ts`: operações protegidas por `requireRosangela()` e sessão.
- `src/app/api/exportacao/route.ts`: exportação autenticada de backup/CSV; **não** deve ser exposta como API genérica ao assistente.
- `prisma/schema.prisma`: modelos de cliente, serviço, agendamento, atendimento e pagamento; datasource PostgreSQL.

## Próximas tarefas técnicas
1. Auditar repositórios de consulta, regras de horários livres e cálculos financeiros, incluindo pagamentos parciais, descontos e estornos.
2. Implementar endpoints específicos e mínimos de leitura para agenda por data, disponibilidade por serviço/duração, atendimentos por período e resumo financeiro por período.
3. Implementar autenticação delegada por usuária, escopos de leitura, limites de requisição e logs sem dados pessoais sensíveis.
4. Definir contrato OpenAPI para integração com ChatGPT; testar em ambiente de desenvolvimento com dados não sensíveis.
5. Verificar resultado contra o aplicativo e só então propor implantação, sem alterar produção automaticamente.

## Regras
- Nunca colocar tokens, senhas ou dados reais de clientes no repositório.
- Não confundir valores estimados/agendados, valores de serviços realizados e dinheiro efetivamente recebido.
- Não permitir escrita ou exportação completa por padrão.
- Manter a branch isolada de `main`; nenhuma publicação automática.
