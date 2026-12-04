# Implantação de teste sem acesso à sessão real

Esta cópia parte do código original, preserva a licença MIT e pode ser publicada como um repositório novo. Crie um primeiro commit a partir destes arquivos. Mantenha o repositório atual privado e independente, inclusive seu histórico. Não copie `auth/`, `sessao/`, `.env` ou `.git` do repositório atual.

## Preparação

1. Crie um repositório público novo para o código e outro privado, dedicado exclusivamente ao armazenamento de teste. Use a branch `main` nos dois.
2. Vincule um número de WhatsApp separado no ambiente local, com `AUTH_DIR` apontando para uma pasta de teste. Com o bot parado, use `node scripts/session-vault.mjs encrypt` com `AUTH_DIR` e `WA_SESSION_PASSWORD` definidos no ambiente. Use uma senha longa e aleatória, exclusiva para esse número. Envie somente o arquivo cifrado `auth/session.enc` ao repositório privado de teste.
3. Crie um token refinado do GitHub limitado ao repositório privado de teste, com permissão **Contents: Read and write**. Ele permite escrita no repositório selecionado inteiro, por isso mantenha nesse repositório somente a sessão de teste. O Worker restringe as operações ao arquivo `auth/session.enc`.
4. Publique o Worker com a configuração da pasta `worker/`. No painel do Cloudflare, defina `STORAGE_TOKEN` como Secret e as demais variáveis conforme a tabela abaixo. Sem SHA aprovado, o Worker recusa todas as solicitações.
5. No repositório público, crie o ambiente **bot-teste**, restrito à branch `main`. Configure sua variável `SESSION_WORKER_URL` e seu Secret `WA_SESSION_PASSWORD` com a senha de teste do passo 2. Restrinja quem pode escrever no repositório e revise alterações de workflow. Um workflow autorizado a usar esse ambiente pode receber o Secret. O Worker controla separadamente o acesso ao arquivo cifrado.

| Variável do Worker | Valor |
| --- | --- |
| `OIDC_AUDIENCE` | Origem HTTPS do Worker, igual a `SESSION_WORKER_URL`, sem barra final |
| `PUBLIC_REPOSITORY` | Nome completo `dono/repositório` do repositório público |
| `PUBLIC_REPOSITORY_ID` | ID numérico do repositório público, como texto |
| `PUBLIC_OWNER_ID` | ID numérico do dono do repositório público, como texto |
| `APPROVED_SHAS` | SHAs completos revisados, separados por vírgulas. No piloto atual, mantenha os dois SHAs já aprovados; remova um apenas quando decidir revogá-lo. |
| `STORAGE_REPOSITORY` | Nome completo do repositório privado dedicado a testes |
| `STORAGE_TOKEN` | Secret com o token refinado do passo 3 |

## Aprovação, execução e recuperação

1. Revise o commit, incluindo dependências e workflows. Aguarde o workflow **testes** passar para o mesmo SHA em `main`. Cadastre esse SHA no Worker só após a revisão e os testes.
2. Execute **Bot aprovado (teste manual)** para iniciar imediatamente. O processo fica online por até 5 h 55 min, salva a sessão cifrada e encerra antes do limite de seis horas do runner.
3. O workflow **Verificar e iniciar bot** também confere, a cada 15 minutos, se há uma execução do bot em andamento ou aguardando runner. Se não houver, ele inicia uma nova execução na branch `main`. O agendamento pode atrasar; assim, o Actions não funciona como um serviço de disponibilidade contínua e pode haver uma pausa até a próxima verificação.
4. Confirme o commit do novo arquivo no repositório privado e execute novamente para confirmar que a sessão é reutilizada. Repita com o SHA removido da lista e confirme a recusa antes da leitura da sessão.
5. Simule uma recuperação usando apenas dados de teste. Identifique o commit anterior válido no repositório privado, restaure somente `auth/session.enc` desse commit em um **novo commit** e repita a execução aprovada. Preserve a senha correspondente. Para recuperar, pause novas execuções até terminar a restauração.

O Worker rejeita atualizações com uma versão antiga e o GitHub mantém versões anteriores no histórico privado. O Worker valida o formato externo do arquivo, mas não possui a senha para verificar a integridade do conteúdo cifrado. Uma execução aprovada comprometida pode acessar a sessão durante o teste.

O piloto usa runners hospedados para teste. Para uso operacional, defina onde o bot rodará antes de migrar a sessão real. A migração depende da aprovação do piloto e da escolha de um ambiente de execução apropriado.

- [Identidade OIDC do GitHub Actions](https://docs.github.com/en/actions/reference/security/oidc)
- [Secrets do Cloudflare Workers](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Termos do GitHub Actions](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#actions)
