# Recuperação de mídia — teste isolado

Status: integração na branch de teste; não implantada no bot de produção.

A ideia funcional foi avaliada a partir de https://github.com/vublich/wa-bot (commit f9e04ed265f5186560991893b8f984f4e60b6fe8). Esta integração usa as dependências existentes e não executa nem instala o projeto externo.

## Uso

Defina `ENABLE_OWN_MEDIA_RECOVERY=true` no ambiente de teste. O padrão é desativado. Na conta conectada ao bot, responda à foto ou vídeo de visualização única com `!recuperar`. Qualquer pessoa pode enviar a mídia; somente comandos enviados pela própria conta conectada são aceitos. A saída é enviada exclusivamente para a própria conta, mesmo se o pedido for feito em grupo.

Use apenas com autorização de quem enviou. A recuperação não é garantida: a mídia pode ter expirado, não estar nas mensagens citadas ou não ser disponibilizada ao aparelho conectado. Não lê arquivos do celular nem recupera conteúdo removido do servidor.

## Proteções

- Comando explícito; nenhum download automático ao receber mensagens.
- Somente o dono pode solicitar; comandos de terceiros são ignorados.
- Sem número de destino configurável: usa a identidade da sessão autenticada.
- Foto/vídeo apenas; tamanho anunciado positivo até 16 MB e limite efetivo de bytes no stream.
- Timeout de download de 30 segundos e fechamento do stream.
- Fila compartilhada, com limite de pedidos e um pedido pendente por pessoa/conversa.
- Sem gravar a mídia em arquivo; sem registrar números, legenda ou conteúdo da mídia nessa função.
- Pastas de sessão e logs excluídos do Git. Nenhuma dependência nova.

## Validação e implantação

Testes automatizados cobrem autorização, remetentes variados, grupos e limites reais. Para validar a rede use número e sessão de teste separados. Não execute duas instâncias com a mesma sessão. A branch não pode usar a sessão real sem passar pelas regras do Worker; depois da revisão, o commit integrado precisa de aprovação no Cloudflare.
