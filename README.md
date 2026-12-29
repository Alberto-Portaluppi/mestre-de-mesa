# Mestre de Mesa

Painel do mestre para RPG de mesa, **5E compatible**, em português. É HTML, CSS e JavaScript puros: não instala nada e não precisa de servidor.

## Como usar

Baixe a pasta e abra `index.html` no navegador. Também funciona no GitHub Pages.

Tudo fica salvo no navegador que você usa (`localStorage`). Limpar os dados do navegador apaga as sessões.

## O que tem

- **Sessões**: campanhas, roteiro em Markdown, imagens e combates de cada sessão, em cards que se arrastam.
- **Iniciativa**: ordem de turnos, rodadas, PV, CA, condições, magias com duração e concentração, desfazer e cálculo de multidão.
- **Players**: importa a ficha do jogador em `.json` e mostra o que ele pode fazer no turno. O formato aceito está no exemplo de `tools/test_ficha.js`.
- **Bestiário**: 342 criaturas do SRD 5.2.1, com busca em português. O texto das fichas está em inglês. Dá para editar e criar criaturas.
- **Montar combate**: dificuldade pelo orçamento de XP do SRD.
- **Recompensas**: sorteio de moedas e de itens mágicos do SRD. As fórmulas são deste projeto, não de um livro.
- **Colinha**: ações, condições, regras rápidas e 339 magias resumidas em português.

O conteúdo é só o do SRD. O que existe apenas nos livros não está aqui, mas você pode cadastrar as suas criaturas no Bestiário para uso próprio.

## Testes

```
node tools/test_sync.js
node tools/test_ficha.js
```

## Licenças

Veja [LICENCAS.md](LICENCAS.md).

This work includes material from the System Reference Document 5.2.1 (“SRD 5.2.1”) by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.
